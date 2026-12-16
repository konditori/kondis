import Foundation

extension PersonSearchResult {
    /// Whether the log and records are open to the viewer: always on your own page, else only when following.
    public func canView(own: Bool) -> Bool {
        own || (relation.following && !relation.blockedByViewer && !relation.blockedViewer)
    }
}

/// [existing] followed by the activities of [more] it does not have yet. A page boundary can shift while new
/// activities arrive, so the next page may repeat one already shown.
public func appendingNewActivities(_ existing: [Activity], _ more: [Activity]) -> [Activity] {
    var known = Set(existing.map(\.id))
    var result = existing
    for activity in more where known.insert(activity.id).inserted {
        result.append(activity)
    }
    return result
}

/// Whether to ask for the next page: there is one, nothing is loading, and the last attempt did not fail
/// (a failed page waits for a tap, so a broken server is not asked again on every scroll).
public func shouldLoadMore(nextCursor: String?, loading: Bool, loadingMore: Bool, loadMoreFailed: Bool) -> Bool {
    nextCursor != nil && !loading && !loadingMore && !loadMoreFailed
}
