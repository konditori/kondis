import Foundation

/// The feed's file. Older versions of the app kept every opened detail in it too.
private struct StoredFeed: Codable, Sendable {
    var activities: [String: CachedActivity]
    var details: [String: CachedDetail]?
}

/// One account's [ActivityCache] on disk: the feed in one file and each opened detail in its own, so a change
/// writes only what it touched and starting the app reads only the feed.
///
/// Writes run one after another in the order they were asked for, and reads wait for them.
public final class ActivityCacheStore: @unchecked Sendable {
    /// Details kept on disk; the ones saved longest ago go first.
    public static let detailLimit = 100

    private let feed: JSONFileStore<StoredFeed>
    /// Next to the feed's file, and named after it.
    private let detailDirectory: URL
    private let onFailure: @Sendable (Error) -> Void
    private let lock = NSLock()
    private var tail: Task<Void, Never>?
    /// The newest feed not written yet.
    private var unsavedFeed: [String: CachedActivity]?

    /// The store kept in [url], a JSON file, and a directory beside it.
    public init(url: URL, onFailure: @escaping @Sendable (Error) -> Void = { _ in }) {
        feed = JSONFileStore(url: url)
        detailDirectory = url.deletingPathExtension()
        self.onFailure = onFailure
    }

    public convenience init(accountKey: String, onFailure: @escaping @Sendable (Error) -> Void = { _ in }) {
        let file = JSONFileStore<StoredFeed>(name: ActivityCache.storeName(accountKey: accountKey))
        self.init(url: file.url, onFailure: onFailure)
    }

    /// The saved feed. Its details stay on disk until [detail] asks for one.
    public func load() async -> ActivityCache {
        await flush()
        guard let stored = await feed.load() else { return ActivityCache() }
        let cache = ActivityCache(activities: stored.activities)
        if let details = stored.details {
            // Written by an older version: give each detail its own file, then drop them from the feed's.
            enqueue { store in try await store.adopt(details) }
            saveFeed(cache)
        }
        return cache
    }

    /// A detail saved earlier, or nil when there is none (any more).
    public func detail(id: String) async -> CachedDetail? {
        await flush()
        return await detailFile(id).load()
    }

    public func saveFeed(_ cache: ActivityCache) {
        lock.withLock { unsavedFeed = cache.activities }
        enqueue { store in
            // The newest feed is written once, however many were saved while an earlier write ran.
            guard let activities = store.takeUnsavedFeed() else { return }
            try await store.feed.save(StoredFeed(activities: activities))
        }
    }

    public func saveDetail(_ cached: CachedDetail, id: String) {
        enqueue { store in
            try await store.write(cached, id: id)
            store.dropOldDetails()
        }
    }

    /// Changes a saved detail in place, if there is one.
    public func updateDetail(id: String, _ change: @escaping @Sendable (inout ActivityDetail) -> Void) {
        enqueue { store in
            guard var cached = await store.detailFile(id).load() else { return }
            change(&cached.detail)
            try await store.write(cached, id: id)
        }
    }

    public func removeDetail(id: String) {
        enqueue { store in await store.detailFile(id).clear() }
    }

    /// Waits until every write asked for so far has finished.
    public func flush() async {
        let pending = lock.withLock { tail }
        await pending?.value
    }

    private func enqueue(_ write: @escaping @Sendable (ActivityCacheStore) async throws -> Void) {
        lock.withLock {
            let previous = tail
            tail = Task {
                await previous?.value
                do { try await write(self) } catch { onFailure(error) }
            }
        }
    }

    private func takeUnsavedFeed() -> [String: CachedActivity]? {
        lock.withLock {
            defer { unsavedFeed = nil }
            return unsavedFeed
        }
    }

    /// An id comes from the server, so it is hashed into a name that is safe on disk.
    private func detailFile(_ id: String) -> JSONFileStore<CachedDetail> {
        JSONFileStore(url: detailDirectory.appendingPathComponent("\(fnv1aHex(id.utf8)).json"))
    }

    /// Writes a detail, its file dated [CachedDetail.cachedAt] so that [dropOldDetails] need not read it.
    private func write(_ cached: CachedDetail, id: String) async throws {
        let file = detailFile(id)
        try await file.save(cached)
        let date = Date(timeIntervalSince1970: cached.cachedAt)
        try FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: file.url.path)
    }

    private func adopt(_ details: [String: CachedDetail]) async throws {
        let newest = details.sorted { $0.value.cachedAt > $1.value.cachedAt }.prefix(Self.detailLimit)
        // A file already there was saved by a run that stopped before it finished, or since.
        for (id, cached) in newest where !FileManager.default.fileExists(atPath: detailFile(id).url.path) {
            try await write(cached, id: id)
        }
    }

    private func dropOldDetails() {
        let manager = FileManager.default
        let key = URLResourceKey.contentModificationDateKey
        guard let files = try? manager.contentsOfDirectory(at: detailDirectory, includingPropertiesForKeys: [key]),
              files.count > Self.detailLimit
        else { return }
        let dated = files.map { url in
            (url: url, date: (try? url.resourceValues(forKeys: [key]).contentModificationDate) ?? .distantPast)
        }
        for file in dated.sorted(by: { $0.date > $1.date }).dropFirst(Self.detailLimit) {
            try? manager.removeItem(at: file.url)
        }
    }
}
