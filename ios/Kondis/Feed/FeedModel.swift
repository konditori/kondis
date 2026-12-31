import Foundation
import KondisCore
import Observation

/// The home feed: the cached activities (shown at once, also offline) refreshed from the server, a search, the
/// next page, and the strength workouts other people are lifting right now.
@Observable
final class FeedModel {
    /// What the search field holds. The cache filters on it at once; the server is asked after a pause.
    var search = ""
    private(set) var total: Int?
    private(set) var nextCursor: String?
    private(set) var refreshing = false
    private(set) var loadingMore = false
    private(set) var error: ActionError?
    private var live = LiveStrengthList()

    private let repository: ActivityRepository
    private let app: AppModel
    @ObservationIgnored private var refreshGeneration = 0
    /// The end of the list came into view during a refresh; it will not do so again while it stays there.
    @ObservationIgnored private var endReached = false
    /// The query of the last refresh that reached the server, so coming back to the screen does not reload it.
    @ObservationIgnored private var refreshedQuery: String?
    @ObservationIgnored private var age: FeedAge
    /// The refresh that [refreshIfOld] started.
    @ObservationIgnored private var quietRefresh: Task<Void, Never>?
    /// Whether the start of the feed is in view.
    @ObservationIgnored var atStart = false {
        didSet { if !atStart { cancelQuietRefresh() } }
    }

    init(repository: ActivityRepository = .shared, app: AppModel = .shared, age: FeedAge = .atLaunch) {
        self.repository = repository
        self.app = app
        self.age = age
    }

    /// The search as it is sent: at most 200 characters, as the Android client limits it.
    private var query: String { String(search.prefix(200)) }

    /// The cached activities the search matches, newest first.
    var activities: [Activity] { repository.activities(search: query) }

    /// Live workouts show only on the unfiltered feed.
    var liveStrength: [StrengthLiveActivity] {
        query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? live.workouts : []
    }

    /// Nothing to show yet and nothing has gone wrong: the first load.
    func isInitialLoading(_ activities: [Activity]) -> Bool {
        activities.isEmpty && total == nil && error == nil
    }

    func start() async {
        await repository.load()
    }

    /// Asks the server for the current search: at once the first time, after a pause while typing, and not at
    /// all when the screen comes back with a query it already loaded.
    func searchChanged() async {
        let current = query
        guard current != refreshedQuery else { return }
        if refreshedQuery != nil {
            do {
                try await Task.sleep(for: .milliseconds(350))
            } catch {
                return
            }
        }
        await refresh()
    }

    /// Loads the first page again. A newer refresh supersedes an older one still running.
    func refresh() async {
        cancelQuietRefresh()
        refreshGeneration += 1
        let generation = refreshGeneration
        let current = query
        refreshing = true
        error = nil
        defer { if generation == refreshGeneration { refreshing = false } }
        do {
            let page = try await repository.refresh(search: current)
            guard generation == refreshGeneration else { return }
            show(page, for: current)
            if endReached {
                endReached = false
                Task { await loadMore() }
            }
        } catch {
            guard !isCancellation(error), generation == refreshGeneration else { return }
            logFailure("Could not refresh the feed", error)
            self.error = error.toActionError("could_not_load_feed")
        }
    }

    /// Loads the feed again if it is not new any more: nothing tells of activities that come while the app is away.
    /// Nobody asked for it, so it shows no spinner and no error. Only while the start of the feed is in view, because
    /// further down new cards above would move the reader's, and not during a search, which loads the feed when it is
    /// cleared.
    func refreshIfOld() {
        guard atStart, query.isEmpty, age.isOld(failed: error != nil),
              !refreshing, !loadingMore, quietRefresh == nil else { return }
        quietRefresh = Task {
            // A workout that finished meanwhile is in the feed asked for after this. The events' connection would load
            // the feed again for it.
            if !live.workouts.isEmpty { _ = await loadLive() }
            do {
                try await show(repository.refresh(wanted: { !Task.isCancelled }), for: "")
                error = nil
            } catch {
                if !isCancellation(error) { logFailure("Could not refresh the feed", error) }
            }
            if !Task.isCancelled { quietRefresh = nil }
        }
    }

    /// Loads the feed again for an activity that is new in it. That leaves only the first page, and further down the
    /// reader would lose the place, so there it waits until the start of the feed comes into view.
    func refreshForNewActivity() async {
        if atStart || refreshing || !query.isEmpty { await refresh() } else { age.expire() }
    }

    private func cancelQuietRefresh() {
        quietRefresh?.cancel()
        quietRefresh = nil
    }

    private func show(_ page: PageResult, for query: String) {
        total = page.total
        nextCursor = page.nextCursor
        refreshedQuery = query
        age.loaded()
    }

    /// Loads the next page, after the refresh when one is under way.
    func loadMore() async {
        guard !refreshing else {
            endReached = true
            return
        }
        guard let cursor = nextCursor, !loadingMore else { return }
        // This page belongs below the feed as it is now.
        cancelQuietRefresh()
        let generation = refreshGeneration
        loadingMore = true
        error = nil
        defer { loadingMore = false }
        do {
            let page = try await repository.loadMore(cursor: cursor, search: query)
            guard generation == refreshGeneration else { return }
            total = page.total
            nextCursor = page.nextCursor
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not load more of the feed", error)
            self.error = error.toActionError("could_not_load_more")
        }
    }

    /// Follows other people's strength workouts while the feed is on screen. Their cards take each change from
    /// its event. The list of live workouts reloads when the connection opens and when one starts, and the feed
    /// when one has finished, since it is an activity then.
    func watchLiveStrength() async {
        for await event in ActivityEventClient.shared.observeStrength() {
            if event.isConnected {
                await refreshLive()
                refreshIfOld()
            } else if event.type == "live-strength.updated" {
                switch live.apply(event) {
                case .nothing: break
                case .live: await refreshLive()
                case .activities: await refreshForNewActivity()
                }
            }
        }
    }

    private func refreshLive() async {
        if await loadLive() == .activities { await refreshForNewActivity() }
    }

    private func loadLive() async -> LiveStrengthList.Reload {
        do {
            let current = try await app.api().liveStrengthActivities()
            return live.replace(with: current)
        } catch {
            logFailure("Could not load live workouts", error)
            return .nothing
        }
    }
}

extension FeedAge {
    /// Always old with the launch argument `-kondis-feed-is-old`, so that a UI test need not wait a minute.
    static var atLaunch: FeedAge {
        #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-kondis-feed-is-old") { return FeedAge(fresh: .zero) }
        #endif
        return FeedAge()
    }
}
