import Foundation
import KondisCore

/// People and the viewer's relations to them, as the Android client's SocialRepository: search, follow
/// requests, blocks, and a person's profile data.
struct SocialRepository {
    var app: AppModel = .shared

    func searchPeople(_ query: String) async throws -> [PersonSearchResult] {
        try await app.api().people(query: peopleQuery(query))
    }

    func follow(_ id: String) async throws { try await app.api().follow(id: id) }

    func cancelFollowRequest(_ id: String) async throws { try await app.api().cancelFollowRequest(id: id) }

    func unfollow(_ id: String) async throws { try await app.api().unfollow(id: id) }

    func block(_ id: String) async throws { try await app.api().block(id: id) }

    func unblock(_ id: String) async throws { try await app.api().unblock(id: id) }

    /// Does what the follow button offers for [relation]: follow, cancel the request, or unfollow.
    func perform(_ action: FollowAction, on id: String) async throws {
        switch action {
        case .follow: try await follow(id)
        case .cancelRequest: try await cancelFollowRequest(id)
        case .unfollow: try await unfollow(id)
        }
    }

    /// The signed-in account's id, from settings, or asked of the server before it was stored.
    func ownId() async throws -> String {
        if let id = app.accountId { return id }
        return try await app.api().me().id
    }

    func person(_ id: String) async throws -> PersonSearchResult { try await app.api().person(id: id) }

    func activities(_ id: String, cursor: String? = nil) async throws -> ActivityPage {
        try await app.api().personActivities(id: id, cursor: cursor)
    }

    func totals(_ id: String, timeZone: String) async throws -> ActivityTotals {
        try await app.api().personActivityTotals(id: id, timeZone: timeZone)
    }

    func records(_ id: String) async throws -> ProfileRecords { try await app.api().personRecords(id: id) }
}
