import Foundation

/// The feed's copy of an activity, which its page shows until the detail is there. It is held apart from the
/// detail and never stored as one, and belongs to the account whose feed it came from.
public struct ActivityFeedCopy: Sendable {
    /// The card as last held, for when the feed drops the activity.
    private var held: Activity?
    private var accountKey: String?
    /// The server said the activity is gone, or not the viewer's to see.
    private var refused = false

    public init() {}

    /// Starts showing [card], the feed's card of the activity, to the account [accountKey]. Without a card the
    /// last one stays.
    public mutating func hold(_ card: Activity?, accountKey: String?) {
        guard let card else { return }
        held = card
        self.accountKey = accountKey
    }

    /// What the page shows: the [detail] when there is one, else the copy, as [card] when the feed still has it.
    /// The copy shows only while [accountKey], the signed-in account, is the one it belongs to.
    public func shown(detail: ActivityDetail?, card: Activity?, accountKey: String?) -> ShownActivity? {
        if let detail { return ShownActivity(activity: detail, isComplete: true) }
        guard !refused, let held, accountKey != nil, accountKey == self.accountKey else { return nil }
        return ShownActivity(activity: ActivityDetail(card: card ?? held), isComplete: false)
    }

    /// Applies a new like count, and whether the viewer likes the activity when that is known.
    public mutating func applyLikeCount(_ likeCount: Int, liked: Bool? = nil) {
        held?.likeCount = likeCount
        if let liked { held?.viewerLiked = liked }
    }

    /// The detail could not be loaded. When the server refused it, its copy goes too; after any other failure the
    /// copy stays.
    public mutating func detailFailed(_ error: Error) {
        if let http = error as? HTTPError, (400 ..< 500).contains(http.status) { refused = true }
    }
}

/// The activity as its page has it so far.
public struct ShownActivity: Hashable, Sendable {
    public var activity: ActivityDetail
    /// False for the feed's copy: it lacks what only the detail has, and is not to be changed.
    public var isComplete: Bool
}
