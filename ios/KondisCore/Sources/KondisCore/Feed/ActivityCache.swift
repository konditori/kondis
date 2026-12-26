import Foundation

/// An activity in the offline cache, with the text the feed's search matches.
public struct CachedActivity: Codable, Hashable, Sendable {
    public var activity: Activity
    /// Recorded on this device and not uploaded yet: a refresh of the feed must not drop it.
    public var isLocal: Bool
    public var searchableText: String

    public init(activity: Activity, isLocal: Bool = false) {
        self.activity = activity
        self.isLocal = isLocal
        searchableText = Self.searchableText(activity)
    }

    static func searchableText(_ activity: Activity) -> String {
        [activity.name, activity.description, activity.sport].compactMap { $0 }.joined(separator: " ").lowercased()
    }
}

public struct CachedDetail: Codable, Hashable, Sendable {
    public var detail: ActivityDetail
    /// When it was saved, in seconds since 1970.
    public var cachedAt: Double

    public init(detail: ActivityDetail, cachedAt: Double) {
        self.detail = detail
        self.cachedAt = cachedAt
    }
}

/// One account's offline copy of the feed and the activity details it opened last, as the Android client keeps
/// them in Room. [ActivityCacheStore] saves it per account, so accounts on different servers never see each
/// other's activities, and has more details on disk than are held here.
public struct ActivityCache: Hashable, Sendable {
    /// Keyed by activity id.
    public var activities: [String: CachedActivity]
    /// The last [detailLimit] details opened or saved. A detail holds the whole track, so the rest stay on disk.
    public private(set) var details: [String: CachedDetail] = [:]
    /// The ids of [details], the one to drop next first.
    private var detailOrder: [String] = []

    /// The feed shows at most this many cached activities, as the Android client's query does.
    public static let listLimit = 250
    public static let detailLimit = 10

    public init(activities: [String: CachedActivity] = [:]) {
        self.activities = activities
    }

    /// The file name of [accountKey]'s cache. The key holds a URL, so it is hashed into a name that is safe on
    /// disk and does not reveal the server.
    public static func storeName(accountKey: String) -> String {
        "activities-\(fnv1aHex(accountKey))"
    }

    /// The cached activities newest first, those matching [search] (in name, description or sport) when it is
    /// not blank.
    public func activities(search: String = "", limit: Int = ActivityCache.listLimit) -> [Activity] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let matching = activities.values.filter { query.isEmpty || $0.searchableText.contains(query) }
        return matching
            .sorted { lhs, rhs in
                lhs.activity.startedAt == rhs.activity.startedAt
                    ? lhs.activity.id > rhs.activity.id
                    : lhs.activity.startedAt > rhs.activity.startedAt
            }
            .prefix(limit)
            .map(\.activity)
    }

    public func activity(id: String) -> Activity? { activities[id]?.activity }

    public func detail(id: String) -> ActivityDetail? { details[id]?.detail }

    public mutating func upsert(_ list: [Activity]) {
        for activity in list {
            activities[activity.id] = CachedActivity(activity: activity, isLocal: activities[activity.id]?.isLocal ?? false)
        }
    }

    /// The first page of the unfiltered feed replaces every activity from the server; ones recorded here and
    /// not uploaded yet stay.
    public mutating func replaceRemote(with list: [Activity]) {
        activities = activities.filter(\.value.isLocal)
        upsert(list)
    }

    /// Keeps a detail at hand under [id], dropping the one kept longest without being saved or read again.
    public mutating func holdDetail(_ cached: CachedDetail, id: String) {
        details[id] = cached
        detailOrder.removeAll { $0 == id }
        detailOrder.append(id)
        if detailOrder.count > Self.detailLimit { details[detailOrder.removeFirst()] = nil }
    }

    /// Saves a fresh detail and its feed-card form. The detail holds every computed effort while the feed holds
    /// the curated medal summary and its total, so the card keeps the feed's: opening a detail must not turn
    /// ordinary best efforts into medals in the feed. It keeps the feed's track too, which is simplified for a
    /// card where the detail has more points.
    public mutating func saveDetail(_ detail: ActivityDetail, cachedAt: Double) {
        var summary = Self.card(of: detail)
        let existing = activities[detail.id]
        summary.topBestEfforts = existing?.activity.topBestEfforts
        summary.achievementCount = existing?.activity.achievementCount
        if summary.track != nil, let track = existing?.activity.track { summary.track = track }
        activities[detail.id] = CachedActivity(activity: summary, isLocal: existing?.isLocal ?? false)
        holdDetail(CachedDetail(detail: detail, cachedAt: cachedAt), id: detail.id)
    }

    /// A detail's feed card, its track thinned to what a card's map draws.
    private static func card(of detail: ActivityDetail) -> Activity {
        var card = detail.summary()
        if let track = card.track {
            card.track?.coordinates = downsampleRoutePoints(track.coordinates, maxPoints: RoutePreviewGeometry.maxPoints)
        }
        return card
    }

    /// Applies a like count to the cached card and detail. The one a live event brings does not say whose like
    /// changed, so without [liked] the viewer's heart stays.
    public mutating func applyLikeCount(id: String, _ likeCount: Int, liked: Bool? = nil) {
        activities[id]?.activity.likeCount = likeCount
        details[id]?.detail.likeCount = likeCount
        guard let liked else { return }
        activities[id]?.activity.viewerLiked = liked
        details[id]?.detail.viewerLiked = liked
    }

    /// The comments the cached copies of an activity count, or nil when it is not cached.
    public func commentCount(id: String) -> Int? {
        details[id]?.detail.commentCount ?? activities[id]?.activity.commentCount
    }

    /// Raises the comment count to [count] after a comment was posted. A refresh that already counted it wins.
    public mutating func applyCommentCount(id: String, atLeast count: Int) {
        if let activity = activities[id]?.activity {
            activities[id]?.activity.commentCount = max(activity.commentCount, count)
        }
        if let detail = details[id]?.detail {
            details[id]?.detail.commentCount = max(detail.commentCount, count)
        }
    }

    public mutating func removeImage(id: String, imageId: String) {
        activities[id]?.activity.images.removeAll { $0.id == imageId }
        details[id]?.detail.images.removeAll { $0.id == imageId }
    }

    public mutating func remove(id: String) {
        activities[id] = nil
        details[id] = nil
        detailOrder.removeAll { $0 == id }
    }

    /// Keeps an activity recorded on this device (and its detail, if any) until it is uploaded.
    public mutating func saveLocal(_ activity: Activity, detail: ActivityDetail?, cachedAt: Double) {
        activities[activity.id] = CachedActivity(activity: activity, isLocal: true)
        if let detail { holdDetail(CachedDetail(detail: detail, cachedAt: cachedAt), id: activity.id) }
    }

    /// Swaps a local activity for the uploaded one. The detail stays reachable under the local id too, so a
    /// screen still showing the local activity finds the uploaded one.
    public mutating func replaceLocal(localId: String, with detail: ActivityDetail, cachedAt: Double) {
        activities[localId] = nil
        activities[detail.id] = CachedActivity(activity: Self.card(of: detail))
        let cached = CachedDetail(detail: detail, cachedAt: cachedAt)
        holdDetail(cached, id: detail.id)
        holdDetail(cached, id: localId)
    }
}

/// FNV-1a, 64 bits, in hex: the same on every launch and platform, unlike Hasher.
func fnv1aHex(_ text: String) -> String {
    var hash: UInt64 = 0xCBF2_9CE4_8422_2325
    for byte in text.utf8 {
        hash ^= UInt64(byte)
        hash = hash &* 0x0000_0100_0000_01B3
    }
    return String(hash, radix: 16)
}

/// Where a page of the feed left off: the cursor of the next page, if any, and how many activities match.
public struct PageResult: Hashable, Sendable {
    public var nextCursor: String?
    public var total: Int

    public init(nextCursor: String?, total: Int) {
        self.nextCursor = nextCursor
        self.total = total
    }
}
