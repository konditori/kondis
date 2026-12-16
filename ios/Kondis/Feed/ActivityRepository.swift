import Foundation
import KondisCore
import Observation

/// The feed and the activities it opens, from the server and from an offline copy, as the Android client's
/// ActivityRepository keeps them in Room. Screens read the cached copy (it is observable, so they update when
/// it changes) and call the methods here to refresh it from the server.
///
/// Each account has its own cache file, named by `AppSettings.accountKey`, so accounts never see each other's
/// activities. An answer that arrives after the account changed is dropped.
///
/// The upload queue for recordings saved offline belongs to the recording feature; it keeps its activity on the
/// feed with [saveLocal] and swaps in the uploaded one with [replaceLocal].
@Observable
final class ActivityRepository {
    static let shared = ActivityRepository()

    /// Activities per request of the feed.
    static let feedPageSize = 20

    /// The signed-in account's cached activities and details.
    private(set) var cache = ActivityCache()

    private let app: AppModel
    @ObservationIgnored private var loading: (key: String?, task: Task<Void, Never>)?
    @ObservationIgnored private var lastSave: Task<Void, Never>?

    init(app: AppModel = .shared) {
        self.app = app
    }

    // MARK: Reading the cache

    /// The cached activities, newest first, matching [search] in name, description or sport when it is not blank.
    func activities(search: String = "") -> [Activity] {
        cache.activities(search: search, limit: .max)
    }

    func activity(id: String) -> Activity? { cache.activity(id: id) }

    /// The cached detail of an activity opened before, for showing at once (and offline) while it refreshes.
    func detail(id: String) -> ActivityDetail? { cache.detail(id: id) }

    /// Reads the signed-in account's cache from disk, once per account. Screens call it when they appear, and
    /// every method that changes the cache calls it first.
    func load() async {
        let key = app.settings.accountKey
        if let loading, loading.key == key {
            await loading.task.value
            return
        }
        // Another account's activities must not show while this one's are read.
        cache = ActivityCache()
        let task = Task { [weak self] in
            guard let self else { return }
            let loaded: ActivityCache
            if let key { loaded = await Self.store(key).load() ?? ActivityCache() } else { loaded = ActivityCache() }
            if loading?.key == key { cache = loaded }
        }
        loading = (key, task)
        await task.value
    }

    // MARK: Feed

    /// The first page of the feed. Without a search it replaces the cached feed (keeping activities recorded here
    /// and not uploaded yet); a search adds its matches to the cache.
    func refresh(search: String = "") async throws -> PageResult {
        let key = try await signedInKey()
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let page = try await app.api().feed(limit: Self.feedPageSize, search: query.isEmpty ? nil : query)
        mutate(key) { cache in
            if query.isEmpty { cache.replaceRemote(with: page.activities) } else { cache.upsert(page.activities) }
        }
        return PageResult(nextCursor: page.nextCursor, total: page.total)
    }

    func loadMore(cursor: String, search: String = "") async throws -> PageResult {
        let key = try await signedInKey()
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let page = try await app.api().feed(cursor: cursor, limit: Self.feedPageSize, search: query.isEmpty ? nil : query)
        mutate(key) { $0.upsert(page.activities) }
        return PageResult(nextCursor: page.nextCursor, total: page.total)
    }

    // MARK: One activity

    /// Fetches an activity's detail and caches it with its feed card, which keeps the feed's medal summary.
    @discardableResult
    func refreshDetail(id: String) async throws -> ActivityDetail {
        let key = try await signedInKey()
        let detail = try await app.api().activity(id: id)
        mutate(key) { $0.saveDetail(detail, cachedAt: Date().timeIntervalSince1970) }
        return detail
    }

    /// Likes or unlikes, shows the server's count at once, then refreshes the detail. A failing refresh is only
    /// logged: the like itself went through.
    @discardableResult
    func setLiked(id: String, liked: Bool) async throws -> LikeState {
        let key = try await signedInKey()
        let api = try await app.api()
        let state: LikeState
        if liked {
            state = try await api.like(id: id)
        } else {
            state = try await api.unlike(id: id)
        }
        mutate(key) { $0.applyLike(id: id, state) }
        do {
            try await refreshDetail(id: id)
        } catch {
            logFailure("Could not refresh the activity after a like", error)
        }
        return state
    }

    func comments(id: String, cursor: String? = nil) async throws -> CommentPage {
        try await app.api().comments(id: id, cursor: cursor)
    }

    /// Adds a comment, then refreshes the detail so its count follows.
    @discardableResult
    func addComment(id: String, body: String) async throws -> Comment {
        let comment = try await app.api().comment(id: id, body: body)
        do {
            try await refreshDetail(id: id)
        } catch {
            logFailure("Could not refresh the activity after a comment", error)
        }
        return comment
    }

    func updateActivity(id: String, _ update: ActivityUpdate) async throws {
        _ = try await app.api().updateActivity(id: id, update)
        try await refreshDetail(id: id)
    }

    func deleteActivity(id: String) async throws {
        let key = try await signedInKey()
        try await app.api().deleteActivity(id: id)
        mutate(key) { $0.remove(id: id) }
    }

    func matchedRoutes(id: String) async throws -> MatchedRouteHistory {
        try await app.api().matchedRoutes(id: id)
    }

    func bestEfforts(sport: String, type: String) async throws -> BestEffortHistory {
        try await app.api().bestEfforts(sport: sport, type: type)
    }

    /// Uploads photos to an activity in order, then refreshes it.
    func uploadImages(activityId: String, files: [MultipartFile]) async throws {
        let api = try await app.api()
        for file in files {
            _ = try await api.uploadActivityImage(id: activityId, file: file)
        }
        try await refreshDetail(id: activityId)
    }

    // MARK: Activities recorded on this device

    /// Shows an activity recorded here on the feed until it is uploaded; a refresh of the feed keeps it.
    func saveLocal(_ activity: Activity, detail: ActivityDetail? = nil) async {
        guard let key = await currentKey() else { return }
        mutate(key) { $0.saveLocal(activity, detail: detail, cachedAt: Date().timeIntervalSince1970) }
    }

    /// Replaces a local activity with the uploaded one. Its detail stays reachable under the local id.
    func replaceLocal(localId: String, with detail: ActivityDetail) async {
        guard let key = await currentKey() else { return }
        mutate(key) { $0.replaceLocal(localId: localId, with: detail, cachedAt: Date().timeIntervalSince1970) }
    }

    func removeLocal(id: String) async {
        guard let key = await currentKey() else { return }
        mutate(key) { $0.remove(id: id) }
    }

    // MARK: Storage

    private static func store(_ key: String) -> JSONFileStore<ActivityCache> {
        JSONFileStore(name: ActivityCache.storeName(accountKey: key))
    }

    private func currentKey() async -> String? {
        await load()
        return app.settings.accountKey
    }

    private func signedInKey() async throws -> String {
        guard app.isSignedIn, let key = await currentKey() else { throw KondisError("Sign in before loading activities") }
        return key
    }

    /// Changes the cache of [key] and saves it, unless another account signed in meanwhile.
    private func mutate(_ key: String, _ change: (inout ActivityCache) -> Void) {
        guard key == app.settings.accountKey, loading?.key == key else { return }
        change(&cache)
        let snapshot = cache
        let previous = lastSave
        // Saves run one after another, so an older snapshot never overwrites a newer one.
        lastSave = Task {
            await previous?.value
            do {
                try await Self.store(key).save(snapshot)
            } catch {
                logFailure("Could not save the activity cache", error)
            }
        }
    }
}
