import Foundation
import KondisCore
import Observation

/// A person's page, as the Android client's ProfileViewModel: who they are, their records, monthly totals
/// and their activities a page at a time.
@Observable
final class ProfileModel {
    private(set) var person: PersonSearchResult?
    private(set) var own = false
    /// Nothing to show yet: the first load.
    private(set) var loading = true
    /// Why the last load failed, untranslated.
    private(set) var loadErrorReason: String?
    private(set) var records: ProfileRecords?
    private var log = ActivityLog()
    private(set) var totals: [YearMonth: MonthTotals] = [:]
    private(set) var loadingMore = false
    private(set) var loadMoreFailed = false
    private(set) var busy = false
    /// A follow or block action that failed.
    var actionError: ActionError?

    @ObservationIgnored private var requestedId: String?
    @ObservationIgnored private var userId: String?
    /// Whose session the page was loaded with.
    @ObservationIgnored private var account: String?
    /// The refresh under way, which visits, returns to the app and pulls that come meanwhile wait for.
    @ObservationIgnored private var running: Task<Void, Never>?
    /// Somebody asked for the refresh under way: the log starts over, and an error shows.
    @ObservationIgnored private var asked = false
    /// Bumped when the refresh under way is not wanted any more, so that its answers change nothing.
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var age: FeedAge
    /// The start of the log with new activities that wait for the reader to scroll up; see [show].
    @ObservationIgnored private var waiting: (start: ActivityPage, startsOver: Bool)?
    /// Whether the page is on the screen, not under another one or on another tab.
    @ObservationIgnored var onScreen = false
    /// Whether the start of the log is in view.
    @ObservationIgnored var atStart = true {
        didSet {
            if atStart, let waiting { show(waiting.start, startsOver: waiting.startsOver) }
        }
    }

    /// How many activities a quiet refresh loads at most, to find what changed further down.
    private static let refreshLimit = 500

    init(age: FeedAge = .atLaunch) { self.age = age }

    var activities: [Activity] { log.activities }
    /// The activities by local month.
    var months: [LogMonth] { log.months }
    var nextCursor: String? { log.nextCursor }

    /// Whether the log and records are open to the viewer: always on your own page, else only when following.
    var canView: Bool { person?.canView(own: own) ?? false }

    /// Loads the profile of [id], or of the signed-in account when it is nil. Called on every visit: coming back to
    /// the page keeps it on the screen while it is brought up to date.
    func load(app: AppModel, id: String?) async {
        if requestedId != id || !isSameAccount(app) { forget() }
        requestedId = id
        account = app.settings.accountKey
        await refresh(app: app, quietly: true)
    }

    /// Loads the page again if it is not new any more: nothing tells of activities that come while the app is away.
    func refreshIfOld(app: AppModel) async {
        guard onScreen, running == nil, age.isOld(failed: loadErrorReason != nil) else { return }
        await refresh(app: app, quietly: true)
    }

    /// Loads the page again from the start of the log, for somebody who asked for it.
    func refresh(app: AppModel) async {
        await refresh(app: app, quietly: false)
    }

    private func refresh(app: AppModel, quietly: Bool) async {
        if !quietly { asked = true }
        if running == nil {
            let current = generation
            // Unstructured, so leaving the screen mid-load still settles the state instead of leaving a spinner.
            running = Task {
                await performRefresh(app: app, generation: current)
                if current == generation {
                    running = nil
                    asked = false
                }
            }
        }
        await running?.value
    }

    private func stopRefresh() {
        generation += 1
        running?.cancel()
        running = nil
        asked = false
    }

    /// Back to an empty page, for another person or another account.
    private func forget() {
        stopRefresh()
        userId = nil
        person = nil
        own = false
        loading = true
        loadErrorReason = nil
        clearLog()
        loadingMore = false
        actionError = nil
    }

    private func clearLog() {
        records = nil
        totals = [:]
        log = ActivityLog()
        waiting = nil
        loadMoreFailed = false
    }

    private func performRefresh(app: AppModel, generation current: Int) async {
        if person == nil {
            loading = true
            loadErrorReason = nil
        }
        do {
            let api = try await app.api()
            let ownId: String
            if let accountId = app.accountId {
                ownId = accountId
            } else {
                ownId = try await api.me().id
            }
            let target = requestedId ?? ownId
            let isOwn = target == ownId
            // Your own page is always open to you, so its log need not wait for who you are.
            async let ownContent: Void = isOwn
                ? loadContent(api: api, id: target, generation: current, app: app) : ()
            let person = try await api.person(id: target)
            guard isCurrent(current, app) else { return }
            // Following somebody opens their log, which is not here yet.
            if !canView { loading = true }
            userId = target
            self.person = person
            own = isOwn
            if isOwn {
                try await ownContent
            } else if canView {
                try await loadContent(api: api, id: target, generation: current, app: app)
            } else {
                clearLog()
            }
            guard isCurrent(current, app) else { return }
            loadErrorReason = nil
            age.loaded()
        } catch {
            logFailure("Could not load profile", error)
            // Nobody waits for a quiet refresh, so what is on the screen stays as it is.
            if isCurrent(current, app), !isCancellation(error), asked || loading { loadErrorReason = errorReason(error) }
        }
        if current == generation { loading = false }
    }

    /// Whether the answers of the refresh [generation] still belong here.
    private func isCurrent(_ generation: Int, _ app: AppModel) -> Bool {
        generation == self.generation && isSameAccount(app)
    }

    /// Whether the account that the page was loaded with is still signed in. One without a known id has just signed in.
    private func isSameAccount(_ app: AppModel) -> Bool {
        account == nil || account == app.settings.accountKey
    }

    private func loadContent(api: KondisAPI, id: String, generation current: Int, app: AppModel) async throws {
        async let page = api.personActivities(id: id)
        // Records and totals decorate the log, so a failure in either leaves the log standing.
        async let records = Self.records(api: api, id: id)
        async let totals = Self.totals(api: api, id: id)
        let shown = self.totals

        /// Loads on after [start] while the log needs it. When very much changed, the log starts over instead.
        func extended(
            _ start: ActivityPage, totals: [YearMonth: MonthTotals]?
        ) async throws -> (start: ActivityPage, startsOver: Bool) {
            var start = start
            while isCurrent(current, app), let cursor = start.nextCursor,
                  log.needsMore(after: start, totals: totals, shown: shown) {
                if asked || start.activities.count >= Self.refreshLimit { return (start, true) }
                let next = try await api.personActivities(id: id, cursor: cursor)
                start = ActivityPage(
                    activities: appendingNewActivities(start.activities, next.activities),
                    nextCursor: next.nextCursor
                )
            }
            return (start, asked)
        }

        let first = try await extended(page, totals: nil)
        guard isCurrent(current, app) else { return }
        show(first.start, startsOver: first.startsOver)
        let loadedRecords = await records
        let loadedTotals = await totals
        guard isCurrent(current, app) else { return }
        self.records = loadedRecords ?? self.records
        self.totals = loadedTotals ?? self.totals
        guard !first.startsOver else { return }
        // The totals may tell of a change further down.
        let second = try await extended(first.start, totals: loadedTotals)
        guard isCurrent(current, app), second != first else { return }
        show(second.start, startsOver: second.startsOver)
    }

    /// Brings the log up to date with its [start] as the server has it now, or [startsOver] with that alone. Further
    /// down new rows above would move the reader's, so there they wait until the start is in view again.
    private func show(_ start: ActivityPage, startsOver: Bool) {
        let adding = atStart || asked || log.activities.isEmpty
        waiting = adding ? nil : (start, startsOver)
        if startsOver, adding {
            log = ActivityLog(start)
        } else {
            let refreshed = log.refreshed(with: start, addingNew: adding)
            if refreshed != log { log = refreshed }
        }
        loadMoreFailed = false
    }

    private nonisolated static func records(api: KondisAPI, id: String) async -> ProfileRecords? {
        do {
            return try await api.personRecords(id: id)
        } catch {
            logFailure("Could not load records", error)
            return nil
        }
    }

    private nonisolated static func totals(api: KondisAPI, id: String) async -> [YearMonth: MonthTotals]? {
        do {
            return try await api.personActivityTotals(id: id, timeZone: TimeZone.current.identifier).byMonth()
        } catch {
            logFailure("Could not load monthly totals", error)
            return nil
        }
    }

    func loadMore(app: AppModel) async {
        guard let id = userId, let cursor = nextCursor, !loadingMore, !loading else { return }
        loadingMore = true
        loadMoreFailed = false
        // A page belongs below the log that it was asked for.
        func isWanted() -> Bool { id == userId && cursor == nextCursor && isSameAccount(app) }
        do {
            let page = try await app.api().personActivities(id: id, cursor: cursor)
            if isWanted() { log.append(page) }
        } catch {
            logFailure("Could not load more activities", error)
            // A cancelled page (scrolled away) is asked for again when the end comes back into view.
            if isWanted(), !isCancellation(error) { loadMoreFailed = true }
        }
        loadingMore = false
    }

    func toggleFollow(app: AppModel) async {
        guard let person else { return }
        let id = person.user.id
        let action = FollowAction(person.relation)
        await act(app: app, errorKey: "could_not_update_follow_request") { api in
            switch action {
            case .unfollow: try await api.unfollow(id: id)
            case .cancelRequest: try await api.cancelFollowRequest(id: id)
            case .follow: try await api.follow(id: id)
            }
        }
    }

    func toggleBlock(app: AppModel) async {
        guard let person else { return }
        let id = person.user.id
        let blocked = person.relation.blockedByViewer
        await act(app: app, errorKey: "could_not_update_block") { api in
            if blocked { try await api.unblock(id: id) } else { try await api.block(id: id) }
        }
    }

    private func act(app: AppModel, errorKey: String, _ action: (KondisAPI) async throws -> Void) async {
        guard !busy else { return }
        busy = true
        actionError = nil
        do {
            try await action(app.api())
            busy = false
            // One under way asked before the action.
            stopRefresh()
            await refresh(app: app)
        } catch {
            logFailure("Profile action failed (\(errorKey))", error)
            busy = false
            if !isCancellation(error) {
                actionError = error.toActionError(errorKey)
            }
        }
    }
}
