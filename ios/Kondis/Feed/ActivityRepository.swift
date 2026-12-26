import Foundation
import KondisCore
import Observation

/// The feed and the activities it opens, from the server and from an offline copy, as the Android client's
/// ActivityRepository keeps them in Room. Screens read the cached copy (it is observable, so they update when
/// it changes) and call the methods here to refresh it from the server.
///
/// Each account has its own [ActivityCacheStore], named by `AppSettings.accountKey`, so accounts never see each
/// other's activities. An answer that arrives after the account changed is dropped.
///
/// The upload queue for recordings saved offline belongs to the recording feature; it keeps its activity on the
/// feed with [saveLocal] and swaps in the uploaded one with [replaceLocal].
@Observable
final class ActivityRepository {
    static let shared = ActivityRepository()

    /// Activities per request of the feed.
    static let feedPageSize = 20

    /// The signed-in account's cached activities, and the details opened last.
    private(set) var cache = ActivityCache()

    private let app: AppModel
    @ObservationIgnored private var loading: (key: String?, task: Task<Void, Never>)?
    @ObservationIgnored private var store: ActivityCacheStore?
    /// The likes answered, and the counts live events brought, since the app started. A request that was under way
    /// meanwhile may bring the state from before one, so it applies those again.
    @ObservationIgnored private var likes: [LikeChange] = []

    init(app: AppModel = .shared) {
        self.app = app
    }

    // MARK: Reading the cache

    /// The cached activities, newest first, matching [search] in name, description or sport when it is not blank.
    func activities(search: String = "") -> [Activity] {
        cache.activities(search: search, limit: .max)
    }

    func activity(id: String) -> Activity? { cache.activity(id: id) }

    /// The cached detail of an activity opened lately, for showing at once (and offline) while it refreshes. One
    /// opened longer ago is there after [loadDetail].
    func detail(id: String) -> ActivityDetail? { cache.detail(id: id) }

    /// Reads the detail of an activity opened before from disk, unless it is in the cache already. Nil when there
    /// is none.
    @discardableResult
    func loadDetail(id: String) async -> ActivityDetail? {
        guard let key = await currentKey(), let store else { return nil }
        if let detail = cache.detail(id: id) { return detail }
        let saved = await store.detail(id: id)
        guard let saved, isCurrent(key) else { return nil }
        // A refresh that finished meanwhile is newer.
        if cache.detail(id: id) == nil { cache.holdDetail(saved, id: id) }
        return cache.detail(id: id)
    }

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
        let previous = store
        let next = key.map { ActivityCacheStore(accountKey: $0) { logFailure("Could not save the activity cache", $0) } }
        store = next
        let task = Task { [weak self] in
            // The account may be coming back while its last changes are still being written.
            await previous?.flush()
            guard let loaded = await next?.load(), let self, loading?.key == key else { return }
            cache = loaded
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
        let answered = likes.count
        let page = try await app.api().feed(limit: Self.feedPageSize, search: query.isEmpty ? nil : query)
        mutate(key) { cache, _ in
            if query.isEmpty { cache.replaceRemote(with: page.activities) } else { cache.upsert(page.activities) }
            for like in likes[answered...] { like.apply(to: &cache) }
        }
        return PageResult(nextCursor: page.nextCursor, total: page.total)
    }

    func loadMore(cursor: String, search: String = "") async throws -> PageResult {
        let key = try await signedInKey()
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let answered = likes.count
        let page = try await app.api().feed(cursor: cursor, limit: Self.feedPageSize, search: query.isEmpty ? nil : query)
        mutate(key) { cache, _ in
            cache.upsert(page.activities)
            for like in likes[answered...] { like.apply(to: &cache) }
        }
        return PageResult(nextCursor: page.nextCursor, total: page.total)
    }

    // MARK: One activity

    /// Fetches an activity's detail and caches it with its feed card, which keeps the feed's medal summary.
    @discardableResult
    func refreshDetail(id: String) async throws -> ActivityDetail {
        let key = try await signedInKey()
        let answered = likes.count
        var detail = try await app.api().activity(id: id)
        for like in likes[answered...] where like.id == id { like.apply(to: &detail) }
        let now = Date().timeIntervalSince1970
        mutate(key) { cache, store in
            cache.saveDetail(detail, cachedAt: now)
            store.saveDetail(CachedDetail(detail: detail, cachedAt: now), id: detail.id)
        }
        return detail
    }

    /// An activity's track with every recorded point; [refreshDetail] gets a simplified one.
    func recordedTrack(id: String) async throws -> Track? {
        try await app.api().recordedTrack(id: id)
    }

    /// Likes or unlikes, and shows the count the server answers with.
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
        apply(LikeChange(id: id, liked: state.liked, likeCount: state.likeCount), key)
        return state
    }

    /// Shows the like count a live event brought.
    func applyLikeCount(id: String, _ likeCount: Int) async {
        guard let key = await currentKey() else { return }
        apply(LikeChange(id: id, liked: nil, likeCount: likeCount), key)
    }

    private func apply(_ like: LikeChange, _ key: String) {
        mutate(key) { cache, store in
            likes.append(like)
            like.apply(to: &cache)
            store.updateDetail(id: like.id) { like.apply(to: &$0) }
        }
    }

    func comments(id: String, cursor: String? = nil) async throws -> CommentPage {
        try await app.api().comments(id: id, cursor: cursor)
    }

    /// Adds a comment and counts it. The comment's own live event may have refreshed the activity before the
    /// server's answer arrives, so the count is raised from what it was when the comment was sent.
    @discardableResult
    func addComment(id: String, body: String) async throws -> Comment {
        let key = try await signedInKey()
        let before = cache.commentCount(id: id)
        let comment = try await app.api().comment(id: id, body: body)
        if let before {
            mutate(key) { cache, store in
                cache.applyCommentCount(id: id, atLeast: before + 1)
                store.updateDetail(id: id) { $0.commentCount = max($0.commentCount, before + 1) }
            }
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
        remove(id, key)
    }

    /// Deletes a photo, on the server and from the cached activity. One already gone there counts as deleted.
    func deleteImage(activityId: String, imageId: String) async throws {
        let key = try await signedInKey()
        do {
            try await app.api().deleteActivityImage(activityId: activityId, imageId: imageId)
        } catch where isHTTPStatus(error, [404]) {}
        mutate(key) { cache, store in
            cache.removeImage(id: activityId, imageId: imageId)
            store.updateDetail(id: activityId) { $0.images.removeAll { $0.id == imageId } }
        }
    }

    func matchedRoutes(id: String) async throws -> MatchedRouteHistory {
        try await app.api().matchedRoutes(id: id)
    }

    func bestEfforts(sport: String, type: String) async throws -> BestEffortHistory {
        try await app.api().bestEfforts(sport: sport, type: type)
    }

    /// Uploads a photo to an activity. It shows after the next [refreshDetail].
    func uploadImage(activityId: String, file: MultipartFile) async throws {
        _ = try await app.api().uploadActivityImage(id: activityId, file: file)
    }

    // MARK: Activities recorded on this device

    /// Shows an activity recorded here on the feed until it is uploaded; a refresh of the feed keeps it.
    func saveLocal(_ activity: Activity, detail: ActivityDetail? = nil) async {
        guard let key = await currentKey() else { return }
        let now = Date().timeIntervalSince1970
        mutate(key) { cache, store in
            cache.saveLocal(activity, detail: detail, cachedAt: now)
            if let detail { store.saveDetail(CachedDetail(detail: detail, cachedAt: now), id: activity.id) }
        }
    }

    /// Replaces a local activity with the uploaded one. Its detail stays reachable under the local id.
    func replaceLocal(localId: String, with detail: ActivityDetail) async {
        guard let key = await currentKey() else { return }
        let now = Date().timeIntervalSince1970
        mutate(key) { cache, store in
            cache.replaceLocal(localId: localId, with: detail, cachedAt: now)
            for id in [detail.id, localId] { store.saveDetail(CachedDetail(detail: detail, cachedAt: now), id: id) }
        }
    }

    func removeLocal(id: String) async {
        guard let key = await currentKey() else { return }
        remove(id, key)
    }

    // MARK: Storage

    private func currentKey() async -> String? {
        await load()
        return app.settings.accountKey
    }

    private func signedInKey() async throws -> String {
        guard app.isSignedIn, let key = await currentKey() else { throw KondisError("Sign in before loading activities") }
        return key
    }

    /// Whether [key]'s account is still the signed-in one and its cache the loaded one.
    private func isCurrent(_ key: String) -> Bool { key == app.settings.accountKey && loading?.key == key }

    private func remove(_ id: String, _ key: String) {
        mutate(key) { cache, store in
            cache.remove(id: id)
            store.removeDetail(id: id)
        }
    }

    /// Changes the cache of [key] and saves its feed, unless another account signed in meanwhile. [change] saves
    /// the details it touches itself.
    private func mutate(_ key: String, _ change: (inout ActivityCache, ActivityCacheStore) -> Void) {
        guard isCurrent(key), let store else { return }
        change(&cache, store)
        store.saveFeed(cache)
    }
}

/// A new like count, and whether the viewer likes the activity when that is known: a live event does not say.
private nonisolated struct LikeChange: Sendable {
    let id: String
    let liked: Bool?
    let likeCount: Int

    func apply(to cache: inout ActivityCache) { cache.applyLikeCount(id: id, likeCount, liked: liked) }

    func apply(to detail: inout ActivityDetail) {
        if let liked { detail.viewerLiked = liked }
        detail.likeCount = likeCount
    }
}
