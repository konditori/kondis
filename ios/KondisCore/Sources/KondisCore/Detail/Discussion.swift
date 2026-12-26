import Foundation

/// How long ago a comment was written, in the steps the discussion shows: "Just now", minutes, hours and days
/// for the first week, then the date.
public enum CommentAge: Hashable, Sendable {
    case justNow
    case minutes(Int)
    case hours(Int)
    case days(Int)
    case date(Date)
    /// The timestamp did not parse; show it as it came.
    case unparsed(String)

    public init(_ instant: String, now: Date = Date()) {
        guard let date = KondisDate.parse(instant) else {
            self = .unparsed(instant)
            return
        }
        let minutes = max(0, Int(now.timeIntervalSince(date) / 60))
        switch minutes {
        case ..<1: self = .justNow
        case ..<60: self = .minutes(minutes)
        case ..<(24 * 60): self = .hours(minutes / 60)
        case ..<(7 * 24 * 60): self = .days(minutes / (24 * 60))
        default: self = .date(date)
        }
    }
}

/// The discussion's comments, oldest first, loaded a page at a time.
public struct CommentThread: Hashable, Sendable {
    public private(set) var comments: [Comment] = []
    public private(set) var nextCursor: String?
    public private(set) var loaded = false

    /// The longest comment the composer accepts, as the Android client limits it.
    public static let maxLength = 2000

    public init() {}

    public var hasMore: Bool { nextCursor != nil }

    /// Replaces everything with the first page.
    public mutating func reset(with page: CommentPage) {
        comments = page.comments
        nextCursor = page.nextCursor
        loaded = true
    }

    /// Adds the next page, skipping any comment already shown (one posted meanwhile).
    public mutating func append(_ page: CommentPage) {
        let known = Set(comments.map(\.id))
        comments += page.comments.filter { !known.contains($0.id) }
        nextCursor = page.nextCursor
        loaded = true
    }

    /// Whether [fresh], this thread being loaded again from its start, needs another page to show as much as this one:
    /// as many comments, or all of them when this one ends where the discussion does.
    public func needsMore(than fresh: CommentThread) -> Bool {
        loaded && fresh.hasMore && (!hasMore || fresh.comments.count < comments.count)
    }

    /// A comment just posted. While later pages are still unloaded it will arrive with them, so it is only
    /// added once the end of the thread is shown.
    public mutating func add(_ comment: Comment) {
        guard !hasMore, !comments.contains(where: { $0.id == comment.id }) else { return }
        comments.append(comment)
    }
}
