import Foundation

/// What the follow button does for a person, given how the viewer relates to them.
public enum FollowAction: Hashable, Sendable {
    case follow
    case cancelRequest
    case unfollow

    public init(_ relation: SocialRelation) {
        if relation.following {
            self = .unfollow
        } else if relation.outgoingRequest {
            self = .cancelRequest
        } else {
            self = .follow
        }
    }

    /// The button's translation key.
    public var labelKey: String {
        switch self {
        case .follow: "follow"
        case .cancelRequest: "cancel_request"
        case .unfollow: "unfollow"
        }
    }

    /// The relation once the server has done it. A follow becomes a request; the person accepts it later.
    public func applied(to relation: SocialRelation) -> SocialRelation {
        var next = relation
        switch self {
        case .follow: next.outgoingRequest = true
        case .cancelRequest: next.outgoingRequest = false
        case .unfollow: next.following = false
        }
        return next
    }
}

extension KondisAPI {
    /// Does what the follow button offers for a person: follow, cancel the request, or unfollow.
    public func perform(_ action: FollowAction, on id: String) async throws {
        switch action {
        case .follow: try await follow(id: id)
        case .cancelRequest: try await cancelFollowRequest(id: id)
        case .unfollow: try await unfollow(id: id)
        }
    }
}

extension SocialRelation {
    /// The translation key of the line under a person's name, or nil when there is nothing to say.
    public var statusKey: String? {
        if blockedByViewer { return "you_blocked_this_person" }
        if following { return "following" }
        if outgoingRequest { return "request_pending" }
        return nil
    }
}

/// The people search query as it is sent: trimmed, and at most 200 characters, as the Android client limits it.
public func peopleQuery(_ text: String) -> String {
    String(text.prefix(200)).trimmingCharacters(in: .whitespacesAndNewlines)
}
