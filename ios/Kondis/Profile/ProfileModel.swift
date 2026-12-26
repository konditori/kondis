import Foundation
import KondisCore
import Observation

/// A person's page, as the Android client's ProfileViewModel: who they are, their records, monthly totals
/// and their activities a page at a time.
@Observable
final class ProfileModel {
    private(set) var person: PersonSearchResult?
    private(set) var own = false
    private(set) var loading = true
    /// Why the last load failed, untranslated.
    private(set) var loadErrorReason: String?
    private(set) var records: ProfileRecords?
    private(set) var activities: [Activity] = []
    /// The activities grouped by local month, regrouped only when they change.
    private(set) var months: [LogMonth] = []
    private(set) var totals: [YearMonth: MonthTotals] = [:]
    private(set) var nextCursor: String?
    private(set) var loadingMore = false
    private(set) var loadMoreFailed = false
    private(set) var busy = false
    /// A follow or block action that failed.
    var actionError: ActionError?

    private var started = false
    private var requestedId: String?
    private var userId: String?
    /// Bumped by every refresh, so an older load that finishes late cannot overwrite a newer one.
    private var generation = 0

    /// Whether the log and records are open to the viewer: always on your own page, else only when following.
    var canView: Bool { person?.canView(own: own) ?? false }

    /// Loads the profile of [id], or of the signed-in account when it is nil. Coming back to the page keeps
    /// what is loaded; pull to refresh reloads it.
    func load(app: AppModel, id: String?) async {
        if started, requestedId == id, userId != nil { return }
        started = true
        requestedId = id
        userId = nil
        await refresh(app: app)
    }

    func refresh(app: AppModel) async {
        generation += 1
        let current = generation
        // Unstructured, so leaving the screen mid-load still settles the state instead of leaving a spinner.
        await Task { await performRefresh(app: app, generation: current) }.value
    }

    private func performRefresh(app: AppModel, generation current: Int) async {
        loading = true
        loadErrorReason = nil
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
            async let ownContent: Void = isOwn ? loadContent(api: api, id: target, generation: current) : ()
            let person = try await api.person(id: target)
            guard current == generation else { return }
            userId = target
            self.person = person
            own = isOwn
            if isOwn {
                try await ownContent
            } else if person.canView(own: false) {
                try await loadContent(api: api, id: target, generation: current)
            } else {
                records = nil
                setActivities([])
                totals = [:]
                nextCursor = nil
            }
        } catch {
            logFailure("Could not load profile", error)
            if current == generation, !isCancellation(error) { loadErrorReason = errorReason(error) }
        }
        if current == generation { loading = false }
    }

    private func loadContent(api: KondisAPI, id: String, generation current: Int) async throws {
        async let page = api.personActivities(id: id)
        // Records and totals decorate the log, so a failure in either leaves the log standing.
        async let records = Self.records(api: api, id: id)
        async let totals = Self.totals(api: api, id: id)
        let first = try await page
        guard current == generation else { return }
        setActivities(first.activities)
        nextCursor = first.nextCursor
        loadMoreFailed = false
        let loadedRecords = await records
        let loadedTotals = await totals
        guard current == generation else { return }
        self.records = loadedRecords
        self.totals = loadedTotals ?? [:]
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
        let current = generation
        loadingMore = true
        loadMoreFailed = false
        do {
            let page = try await app.api().personActivities(id: id, cursor: cursor)
            if current == generation {
                setActivities(appendingNewActivities(activities, page.activities))
                nextCursor = page.nextCursor
            }
        } catch {
            logFailure("Could not load more activities", error)
            // A cancelled page (scrolled away) is asked for again when the end comes back into view.
            if current == generation, !isCancellation(error) { loadMoreFailed = true }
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
            await refresh(app: app)
        } catch {
            logFailure("Profile action failed (\(errorKey))", error)
            busy = false
            if !isCancellation(error) {
                actionError = error.toActionError(errorKey)
            }
        }
    }

    private func setActivities(_ activities: [Activity]) {
        self.activities = activities
        months = groupByLocalMonth(activities)
    }
}
