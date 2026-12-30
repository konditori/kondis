import Foundation

// Requests and answers of the endpoints the app calls, and one method per endpoint, mirroring the Android
// client's KondisApi. Strength training's endpoints live in Strength/StrengthAPI.swift.

public struct LoginRequest: Codable, Sendable {
    public var email: String
    public var password: String
    public init(email: String, password: String) {
        self.email = email
        self.password = password
    }
}

public struct LoginResponse: Codable, Sendable {
    public var accessToken: String
    public var user: LoginUserResponse
}

public struct LoginUserResponse: Codable, Sendable {
    public var id: String
    public var role: String
    public var unitSystem: String?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        role = try c.decode(.role, or: "user")
        unitSystem = try c.decodeIfPresent(String.self, forKey: .unitSystem)
    }
}

public struct CurrentUserResponse: Codable, Sendable {
    public var id: String
    public var email: String
    public var firstName: String
    public var lastName: String
    public var role: String
    public var unitSystem: String?
}

public struct LiveActivityCreateRequest: Codable, Sendable {
    public var clientSessionId: String
    public var sport: String
    public var startedAt: String
    public init(clientSessionId: String, sport: String, startedAt: String) {
        self.clientSessionId = clientSessionId
        self.sport = sport
        self.startedAt = startedAt
    }
}

public struct LivePointRequest: Codable, Hashable, Sendable {
    public var sequence: Int
    public var recordedAt: String
    public var latitude: Double
    public var longitude: Double
    public var altitude: Double?
    public var accuracyMeters: Float
    public init(
        sequence: Int,
        recordedAt: String,
        latitude: Double,
        longitude: Double,
        altitude: Double?,
        accuracyMeters: Float
    ) {
        self.sequence = sequence
        self.recordedAt = recordedAt
        self.latitude = latitude
        self.longitude = longitude
        self.altitude = altitude
        self.accuracyMeters = accuracyMeters
    }
}

public struct LiveActivityPointsRequest: Codable, Sendable {
    public var points: [LivePointRequest]
    public var elapsedSeconds: Int64
    public var distanceMeters: Double
    public init(points: [LivePointRequest], elapsedSeconds: Int64, distanceMeters: Double) {
        self.points = points
        self.elapsedSeconds = elapsedSeconds
        self.distanceMeters = distanceMeters
    }
}

public struct LiveActivityStateRequest: Codable, Sendable {
    public var status: String
    public var elapsedSeconds: Int64
    public var distanceMeters: Double
    public init(status: String, elapsedSeconds: Int64, distanceMeters: Double) {
        self.status = status
        self.elapsedSeconds = elapsedSeconds
        self.distanceMeters = distanceMeters
    }
}

public struct LiveActivityResponse: Codable, Sendable {
    public var id: String
    public var lastSequence: Int
}

public struct LiveActivityShareResponse: Codable, Sendable {
    public var token: String
    public var expiresAt: String?
}

public struct CommentCreateRequest: Codable, Sendable {
    public var body: String
    public init(body: String) { self.body = body }
}

public struct ActivityEventsTicketResponse: Codable, Sendable {
    public var token: String
}

public struct JobCountsResponse: Codable, Hashable, Sendable {
    public var active: Int
    public var queued: Int
    public var deferred: Int
    public var ready: Int
    public var failed: Int
    public var total: Int
}

public struct QueueStateResponse: Codable, Hashable, Sendable {
    public var paused: Bool
}

public struct QueueStatusResponse: Codable, Hashable, Sendable {
    public var jobCounts: JobCountsResponse
    public var queueStatus: QueueStateResponse
}

public struct AllJobStatusResponse: Codable, Hashable, Sendable {
    public var activityParsing: QueueStatusResponse
    public var backgroundTask: QueueStatusResponse
    public var imageProcessing: QueueStatusResponse
    public var storage: QueueStatusResponse
    /// Nil from a server without video processing.
    public var videoProcessing: QueueStatusResponse?
}

public struct JobHistoryEntryResponse: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var queue: String
    public var status: String
    public var createdAt: String
    public var startedAt: String?
    public var finishedAt: String?
    public var durationMs: Int64?
    public var attempt: Int
    public var error: String?
}

public struct JobHistoryResponse: Codable, Hashable, Sendable {
    public var jobs: [JobHistoryEntryResponse]
}

public struct QueueCommandRequest: Codable, Sendable {
    public var command: String
    public init(command: String) { self.command = command }
}

extension KondisAPI {

    // MARK: Account

    public func login(_ request: LoginRequest) async throws -> LoginResponse {
        try await call(.post, "auth/login", body: request)
    }

    public func logout() async throws { try await send(.post, "auth/logout") }

    public func me() async throws -> CurrentUserResponse { try await call(.get, "auth/me") }

    /// Saves only the profile fields in [changes], such as `["unitSystem": "imperial"]`.
    @discardableResult
    public func updateMe(_ changes: JSONValue) async throws -> JSONValue {
        try await call(.patch, "users/me", body: changes)
    }

    public func activityEventsTicket() async throws -> ActivityEventsTicketResponse {
        try await call(.post, "auth/activity-events-ticket")
    }

    // MARK: Jobs (admin)

    public func jobStatus() async throws -> AllJobStatusResponse { try await call(.get, "jobs") }

    public func jobHistory(limit: Int = 75) async throws -> JobHistoryResponse {
        try await call(.get, "jobs/history", query: [("limit", String(limit))])
    }

    public func updateJobQueue(name: String, command: String) async throws -> QueueStatusResponse {
        try await call(.put, "jobs/\(name.pathSegment)", body: QueueCommandRequest(command: command))
    }

    // MARK: Live activities

    public func createLiveActivity(_ request: LiveActivityCreateRequest) async throws -> LiveActivityResponse {
        try await call(.post, "live-activities", body: request)
    }

    public func uploadLivePoints(id: String, _ request: LiveActivityPointsRequest) async throws -> LiveActivityResponse {
        try await call(.post, "live-activities/\(id.pathSegment)/points", body: request)
    }

    public func updateLiveActivity(id: String, _ request: LiveActivityStateRequest) async throws -> LiveActivityResponse {
        try await call(.patch, "live-activities/\(id.pathSegment)", body: request)
    }

    public func createLiveActivityShare(id: String) async throws -> LiveActivityShareResponse {
        try await call(.post, "live-activities/\(id.pathSegment)/share")
    }

    public func discardLiveActivity(id: String) async throws {
        try await send(.delete, "live-activities/\(id.pathSegment)")
    }

    // MARK: Activities

    public func activities(cursor: String? = nil, limit: Int = 50, search: String? = nil) async throws -> ActivityPage {
        try await call(.get, "activities", query: [("cursor", cursor), ("limit", String(limit)), ("search", search)])
    }

    public func feed(cursor: String? = nil, limit: Int = 50, search: String? = nil) async throws -> ActivityPage {
        try await call(.get, "feed", query: [("cursor", cursor), ("limit", String(limit)), ("search", search)])
    }

    /// What an activity's page shows. Its track has the points that show on a map of the whole route;
    /// [recordedTrack] has all of them. An older server sends everything here.
    public func activity(id: String) async throws -> ActivityDetail {
        try await call(.get, "activities/\(id.pathSegment)", query: [("track", "simplified"), ("analysis", "profile")])
    }

    /// An activity's track with every recorded point.
    public func recordedTrack(id: String) async throws -> Track? {
        let route: ActivityRoute = try await call(.get, "activities/\(id.pathSegment)", query: [("analysis", "none")])
        return route.track
    }

    public func like(id: String) async throws -> LikeState {
        try await call(.put, "activities/\(id.pathSegment)/like")
    }

    public func unlike(id: String) async throws -> LikeState {
        try await call(.delete, "activities/\(id.pathSegment)/like")
    }

    public func comments(id: String, cursor: String? = nil, limit: Int = 50) async throws -> CommentPage {
        try await call(.get, "activities/\(id.pathSegment)/comments", query: [("cursor", cursor), ("limit", String(limit))])
    }

    public func comment(id: String, body: String) async throws -> Comment {
        try await call(.post, "activities/\(id.pathSegment)/comments", body: CommentCreateRequest(body: body))
    }

    public func updateActivity(id: String, _ update: ActivityUpdate) async throws -> Activity {
        try await call(.put, "activities/\(id.pathSegment)", body: update)
    }

    public func deleteActivity(id: String) async throws {
        try await send(.delete, "activities/\(id.pathSegment)")
    }

    public func matchedRoutes(id: String) async throws -> MatchedRouteHistory {
        try await call(.get, "activities/\(id.pathSegment)/matched-routes")
    }

    public func bestEfforts(sport: String, type: String) async throws -> BestEffortHistory {
        try await call(.get, "activities/best-efforts/\(sport.pathSegment)/\(type.pathSegment)")
    }

    /// Sent again with the same [externalId], a file is stored once. [name] is what the activity will be called.
    public func uploadActivity(_ file: MultipartFile, externalId: String, name: String) async throws -> UploadResponse {
        // With a blank name, or one over 200 UTF-16 units, the server refuses the file.
        let name = String(decoding: name.trimmingCharacters(in: .whitespacesAndNewlines).utf16.prefix(200), as: UTF16.self)
        return try await upload(
            "upload/activity",
            file: file,
            fields: ["externalId": externalId].merging(name.isEmpty ? [:] : ["name": name]) { $1 }
        )
    }

    public func upload(id: String) async throws -> ActivityUpload {
        try await call(.get, "uploads/\(id.pathSegment)")
    }

    public func uploadActivityImage(id: String, file: MultipartFile, caption: String? = nil) async throws -> ActivityImage {
        try await uploadRaw(
            "activities/\(id.pathSegment)/images",
            file: file,
            query: [("filename", file.fileName), ("caption", caption)]
        )
    }

    /// Moves a photo to [sortOrder] among the activity's photos; its caption stays as it is.
    @discardableResult
    public func updateActivityImageOrder(activityId: String, imageId: String, sortOrder: Int) async throws -> ActivityImage {
        try await call(
            .patch,
            "activities/\(activityId.pathSegment)/images/\(imageId.pathSegment)",
            body: ActivityImageOrder(sortOrder: sortOrder)
        )
    }

    public func deleteActivityImage(activityId: String, imageId: String) async throws {
        try await send(.delete, "activities/\(activityId.pathSegment)/images/\(imageId.pathSegment)")
    }

    // MARK: People

    public func people(query: String) async throws -> [PersonSearchResult] {
        try await call(.get, "people", query: [("query", query)])
    }

    public func person(id: String) async throws -> PersonSearchResult {
        try await call(.get, "people/\(id.pathSegment)")
    }

    /// A page of someone's log, without the route tracks: the log draws no maps.
    public func personActivities(id: String, cursor: String? = nil, limit: Int = 50) async throws -> ActivityPage {
        try await call(
            .get, "people/\(id.pathSegment)/activities",
            query: [("cursor", cursor), ("limit", String(limit)), ("track", "none")]
        )
    }

    /// Totals per local month and sport; [timeZone] places activities saved without an offset.
    public func personActivityTotals(id: String, timeZone: String) async throws -> ActivityTotals {
        try await call(.get, "people/\(id.pathSegment)/activities/totals", query: [("timeZone", timeZone)])
    }

    public func personRecords(id: String) async throws -> ProfileRecords {
        try await call(.get, "people/\(id.pathSegment)/records")
    }

    public func block(id: String) async throws { try await send(.put, "people/\(id.pathSegment)/block") }
    public func unblock(id: String) async throws { try await send(.delete, "people/\(id.pathSegment)/block") }
    public func follow(id: String) async throws { try await send(.post, "people/\(id.pathSegment)/follow-request") }
    public func cancelFollowRequest(id: String) async throws {
        try await send(.delete, "people/\(id.pathSegment)/follow-request")
    }

    public func unfollow(id: String) async throws { try await send(.delete, "people/\(id.pathSegment)/follow") }
}
