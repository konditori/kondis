import Foundation

// Mirrors the activity models in ../open-api/kondis-openapi-specs.json, as the Android client's
// app.kondis.model does. Fields with a default there decode to that default when missing.

public struct Activity: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var sport: String
    public var name: String?
    public var description: String?
    public var excludeFromRankings: Bool
    public var tags: [String]
    public var startedAt: String
    public var timezoneOffsetMinutes: Int?
    public var metrics: ActivityMetrics?
    public var createdAt: String
    public var updatedAt: String
    public var topBestEfforts: [BestEffortSummary]?
    public var achievementCount: Int?
    public var track: Track?
    public var images: [ActivityImage]
    public var userId: String?
    public var athlete: SocialUser?
    public var likeCount: Int
    public var commentCount: Int
    public var viewerLiked: Bool
    public var strength: StrengthSummary?
    /// Where the activity took place: the first point of its track, or where a strength workout was done.
    public var location: GeoPoint?

    public init(
        id: String, sport: String, name: String? = nil, description: String? = nil,
        excludeFromRankings: Bool = false, tags: [String] = [], startedAt: String,
        timezoneOffsetMinutes: Int? = nil, metrics: ActivityMetrics? = nil, createdAt: String = "",
        updatedAt: String = "", topBestEfforts: [BestEffortSummary]? = nil, achievementCount: Int? = nil,
        track: Track? = nil, images: [ActivityImage] = [], userId: String? = nil, athlete: SocialUser? = nil,
        likeCount: Int = 0, commentCount: Int = 0, viewerLiked: Bool = false, strength: StrengthSummary? = nil,
        location: GeoPoint? = nil
    ) {
        self.id = id
        self.sport = sport
        self.name = name
        self.description = description
        self.excludeFromRankings = excludeFromRankings
        self.tags = tags
        self.startedAt = startedAt
        self.timezoneOffsetMinutes = timezoneOffsetMinutes
        self.metrics = metrics
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.topBestEfforts = topBestEfforts
        self.achievementCount = achievementCount
        self.track = track
        self.images = images
        self.userId = userId
        self.athlete = athlete
        self.likeCount = likeCount
        self.commentCount = commentCount
        self.viewerLiked = viewerLiked
        self.strength = strength
        self.location = location
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        sport = try c.decode(String.self, forKey: .sport)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        description = try c.decodeIfPresent(String.self, forKey: .description)
        excludeFromRankings = try c.decode(.excludeFromRankings, or: false)
        tags = try c.decode(.tags, or: [])
        startedAt = try c.decode(String.self, forKey: .startedAt)
        timezoneOffsetMinutes = try c.decodeIfPresent(Int.self, forKey: .timezoneOffsetMinutes)
        metrics = try c.decodeIfPresent(ActivityMetrics.self, forKey: .metrics)
        createdAt = try c.decode(.createdAt, or: "")
        updatedAt = try c.decode(.updatedAt, or: "")
        topBestEfforts = try c.decodeIfPresent([BestEffortSummary].self, forKey: .topBestEfforts)
        achievementCount = try c.decodeIfPresent(Int.self, forKey: .achievementCount)
        track = try c.decodeIfPresent(Track.self, forKey: .track)
        images = try c.decode(.images, or: [])
        userId = try c.decodeIfPresent(String.self, forKey: .userId)
        athlete = try c.decodeIfPresent(SocialUser.self, forKey: .athlete)
        likeCount = try c.decode(.likeCount, or: 0)
        commentCount = try c.decode(.commentCount, or: 0)
        viewerLiked = try c.decode(.viewerLiked, or: false)
        strength = try c.decodeIfPresent(StrengthSummary.self, forKey: .strength)
        location = try c.decodeIfPresent(GeoPoint.self, forKey: .location)
    }
}

public struct SocialUser: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var firstName: String
    public var lastName: String
    public var avatarUrl: String?

    public init(id: String, firstName: String, lastName: String, avatarUrl: String? = nil) {
        self.id = id
        self.firstName = firstName
        self.lastName = lastName
        self.avatarUrl = avatarUrl
    }

    public var name: String { "\(firstName) \(lastName)".trimmingCharacters(in: .whitespaces) }
}

public struct SocialRelation: Codable, Hashable, Sendable {
    public var following: Bool
    public var incomingRequest: Bool
    public var outgoingRequest: Bool
    public var blockedByViewer: Bool
    public var blockedViewer: Bool

    public init(
        following: Bool = false,
        incomingRequest: Bool = false,
        outgoingRequest: Bool = false,
        blockedByViewer: Bool = false,
        blockedViewer: Bool = false
    ) {
        self.following = following
        self.incomingRequest = incomingRequest
        self.outgoingRequest = outgoingRequest
        self.blockedByViewer = blockedByViewer
        self.blockedViewer = blockedViewer
    }
}

public struct PersonSearchResult: Codable, Hashable, Identifiable, Sendable {
    public var user: SocialUser
    public var relation: SocialRelation
    public var id: String { user.id }

    public init(user: SocialUser, relation: SocialRelation) {
        self.user = user
        self.relation = relation
    }
}

public struct LikeState: Codable, Hashable, Sendable {
    public var liked: Bool
    public var likeCount: Int
}

public struct Comment: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var body: String
    public var createdAt: String
    public var updatedAt: String
    public var user: SocialUser
}

public struct CommentPage: Codable, Hashable, Sendable {
    public var comments: [Comment]
    public var nextCursor: String?
}

/// A photo's new place among the activity's photos, the body of the request that moves it.
public struct ActivityImageOrder: Codable, Hashable, Sendable {
    public var sortOrder: Int

    public init(sortOrder: Int) {
        self.sortOrder = sortOrder
    }
}

/// A photo or a video of an activity. Videos share the photos' list, order and endpoints; an older server sends
/// no `kind`, and everything it sends is a photo.
public struct ActivityImage: Codable, Hashable, Identifiable, Sendable {
    public static let imageKind = "image"
    public static let videoKind = "video"

    public var id: String
    public var kind: String
    public var caption: String?
    public var sortOrder: Int
    public var width: Int?
    public var height: Int?
    /// A video's length; nil for photos and until the server has read it.
    public var durationMs: Int64?
    /// `uploading`, `pending`, `processing`, `ready` or `failed`. Activities carry only ready ones.
    public var status: String
    /// How far a video's conversion has come, 0…1, while it is processing.
    public var progress: Double?
    /// Why a video's processing failed, for its owner.
    public var error: String?
    public var thumbnail: String?
    /// For a video, its poster frame.
    public var preview: String?
    /// The file as it was uploaded. For a video it is the video itself, never an image to show.
    public var original: String?
    /// The playable MP4 of a ready video.
    public var video: String?

    public var isVideo: Bool { kind == Self.videoKind }

    public init(
        id: String,
        kind: String = ActivityImage.imageKind,
        caption: String? = nil,
        sortOrder: Int = 0,
        width: Int? = nil,
        height: Int? = nil,
        durationMs: Int64? = nil,
        status: String = "ready",
        progress: Double? = nil,
        error: String? = nil,
        thumbnail: String? = nil,
        preview: String? = nil,
        original: String? = nil,
        video: String? = nil
    ) {
        self.id = id
        self.kind = kind
        self.caption = caption
        self.sortOrder = sortOrder
        self.width = width
        self.height = height
        self.durationMs = durationMs
        self.status = status
        self.progress = progress
        self.error = error
        self.thumbnail = thumbnail
        self.preview = preview
        self.original = original
        self.video = video
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(.kind, or: Self.imageKind)
        caption = try c.decodeIfPresent(String.self, forKey: .caption)
        sortOrder = try c.decode(.sortOrder, or: 0)
        width = try c.decodeIfPresent(Int.self, forKey: .width)
        height = try c.decodeIfPresent(Int.self, forKey: .height)
        durationMs = try c.decodeIfPresent(Int64.self, forKey: .durationMs)
        status = try c.decode(.status, or: "ready")
        progress = try c.decodeIfPresent(Double.self, forKey: .progress)
        error = try c.decodeIfPresent(String.self, forKey: .error)
        thumbnail = try c.decodeIfPresent(String.self, forKey: .thumbnail)
        preview = try c.decodeIfPresent(String.self, forKey: .preview)
        original = try c.decodeIfPresent(String.self, forKey: .original)
        video = try c.decodeIfPresent(String.self, forKey: .video)
    }
}

/// The fields of `PUT activities/{id}`; nil fields are left out and keep their value.
public struct ActivityUpdate: Codable, Hashable, Sendable {
    public var name: String?
    public var description: String?
    public var excludeFromRankings: Bool?
    public var sport: String?
    public var tags: [String]?

    public init(
        name: String? = nil,
        description: String? = nil,
        excludeFromRankings: Bool? = nil,
        sport: String? = nil,
        tags: [String]? = nil
    ) {
        self.name = name
        self.description = description
        self.excludeFromRankings = excludeFromRankings
        self.sport = sport
        self.tags = tags
    }
}

public struct ActivityMetrics: Codable, Hashable, Sendable {
    public var elapsedTime: Double
    public var movingTime: Double?
    public var distance: Double?
    public var elevationGain: Double?
    public var elevationLoss: Double?
    public var avgSpeed: Double?
    public var maxSpeed: Double?
    public var avgHr: Int?
    public var maxHr: Int?
    public var avgCadence: Double?
    public var maxCadence: Double?
    public var avgPower: Double?
    public var maxPower: Double?
    public var normalizedPower: Double?
    public var calories: Double?

    public init(
        elapsedTime: Double,
        movingTime: Double? = nil,
        distance: Double? = nil,
        elevationGain: Double? = nil,
        elevationLoss: Double? = nil,
        avgSpeed: Double? = nil,
        maxSpeed: Double? = nil,
        avgHr: Int? = nil,
        maxHr: Int? = nil,
        avgCadence: Double? = nil,
        maxCadence: Double? = nil,
        avgPower: Double? = nil,
        maxPower: Double? = nil,
        normalizedPower: Double? = nil,
        calories: Double? = nil
    ) {
        self.elapsedTime = elapsedTime
        self.movingTime = movingTime
        self.distance = distance
        self.elevationGain = elevationGain
        self.elevationLoss = elevationLoss
        self.avgSpeed = avgSpeed
        self.maxSpeed = maxSpeed
        self.avgHr = avgHr
        self.maxHr = maxHr
        self.avgCadence = avgCadence
        self.maxCadence = maxCadence
        self.avgPower = avgPower
        self.maxPower = maxPower
        self.normalizedPower = normalizedPower
        self.calories = calories
    }
}

public struct BestEffortSummary: Codable, Hashable, Sendable {
    public var type: String
    public var value: Double
    public var overallRank: Int
    public var yearRank: Int
}

public struct BestEffortHistory: Codable, Hashable, Sendable {
    public var sport: String
    public var type: String
    public var valueKind: String
    public var higherIsBetter: Bool
    public var distance: Double?
    public var duration: Double?
    public var options: [BestEffortOption]
    public var efforts: [BestEffortHistoryEffort]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sport = try c.decode(String.self, forKey: .sport)
        type = try c.decode(String.self, forKey: .type)
        valueKind = try c.decode(String.self, forKey: .valueKind)
        higherIsBetter = try c.decode(Bool.self, forKey: .higherIsBetter)
        distance = try c.decodeIfPresent(Double.self, forKey: .distance)
        duration = try c.decodeIfPresent(Double.self, forKey: .duration)
        options = try c.decode(.options, or: [])
        efforts = try c.decode(.efforts, or: [])
    }
}

public struct BestEffortOption: Codable, Hashable, Sendable {
    public var type: String
    public var valueKind: String
}

public struct BestEffortHistoryEffort: Codable, Hashable, Sendable {
    public var activityId: String
    public var activityName: String?
    public var sport: String
    public var startedAt: String
    public var elapsedTime: Double
    public var value: Double
    public var overallRank: Int
    public var year: Int
    public var yearRank: Int
}

/// A GeoJSON LineString: each coordinate is [longitude, latitude] or [longitude, latitude, altitude].
public struct Track: Codable, Hashable, Sendable {
    public var type: String
    public var coordinates: [[Double]]

    public init(type: String = "LineString", coordinates: [[Double]]) {
        self.type = type
        self.coordinates = coordinates
    }
}

public struct ActivityPage: Codable, Hashable, Sendable {
    public var activities: [Activity]
    public var nextCursor: String?
    public var total: Int

    public init(activities: [Activity], nextCursor: String? = nil, total: Int = 0) {
        self.activities = activities
        self.nextCursor = nextCursor
        self.total = total
    }
}

public struct ActivityDetail: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var sport: String
    public var name: String?
    public var description: String?
    public var excludeFromRankings: Bool
    public var tags: [String]
    public var startedAt: String
    public var timezoneOffsetMinutes: Int?
    public var metrics: ActivityMetrics?
    public var createdAt: String
    public var updatedAt: String
    public var track: Track?
    public var analysis: ActivityAnalysis?
    public var bestEfforts: [BestEffort]?
    public var matchedRouteCount: Int?
    public var images: [ActivityImage]
    public var userId: String?
    public var athlete: SocialUser?
    public var likeCount: Int
    public var commentCount: Int
    public var viewerLiked: Bool
    public var strength: StrengthSummary?
    /// Where the activity took place: the first point of its track, or where a strength workout was done.
    public var location: GeoPoint?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        sport = try c.decode(String.self, forKey: .sport)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        description = try c.decodeIfPresent(String.self, forKey: .description)
        excludeFromRankings = try c.decode(.excludeFromRankings, or: false)
        tags = try c.decode(.tags, or: [])
        startedAt = try c.decode(String.self, forKey: .startedAt)
        timezoneOffsetMinutes = try c.decodeIfPresent(Int.self, forKey: .timezoneOffsetMinutes)
        metrics = try c.decodeIfPresent(ActivityMetrics.self, forKey: .metrics)
        createdAt = try c.decode(.createdAt, or: "")
        updatedAt = try c.decode(.updatedAt, or: "")
        track = try c.decodeIfPresent(Track.self, forKey: .track)
        analysis = try c.decodeIfPresent(ActivityAnalysis.self, forKey: .analysis)
        bestEfforts = try c.decodeIfPresent([BestEffort].self, forKey: .bestEfforts)
        matchedRouteCount = try c.decodeIfPresent(Int.self, forKey: .matchedRouteCount)
        images = try c.decode(.images, or: [])
        userId = try c.decodeIfPresent(String.self, forKey: .userId)
        athlete = try c.decodeIfPresent(SocialUser.self, forKey: .athlete)
        likeCount = try c.decode(.likeCount, or: 0)
        commentCount = try c.decode(.commentCount, or: 0)
        viewerLiked = try c.decode(.viewerLiked, or: false)
        strength = try c.decodeIfPresent(StrengthSummary.self, forKey: .strength)
        location = try c.decodeIfPresent(GeoPoint.self, forKey: .location)
    }

    /// An activity as its page draws it from the feed's [card], without what only the detail has.
    init(card: Activity) {
        id = card.id
        sport = card.sport
        name = card.name
        description = card.description
        excludeFromRankings = card.excludeFromRankings
        tags = card.tags
        startedAt = card.startedAt
        timezoneOffsetMinutes = card.timezoneOffsetMinutes
        metrics = card.metrics
        createdAt = card.createdAt
        updatedAt = card.updatedAt
        track = card.track
        images = card.images
        userId = card.userId
        athlete = card.athlete
        likeCount = card.likeCount
        commentCount = card.commentCount
        viewerLiked = card.viewerLiked
        strength = card.strength
        location = card.location
    }

    /// The feed-card form of this activity.
    public func summary() -> Activity {
        Activity(
            id: id, sport: sport, name: name, description: description,
            excludeFromRankings: excludeFromRankings, tags: tags, startedAt: startedAt,
            timezoneOffsetMinutes: timezoneOffsetMinutes, metrics: metrics, createdAt: createdAt,
            updatedAt: updatedAt, track: track, images: images, userId: userId, athlete: athlete,
            likeCount: likeCount, commentCount: commentCount, viewerLiked: viewerLiked, strength: strength,
            location: location
        )
    }
}

/// The part of an activity that a map to zoom in on needs.
struct ActivityRoute: Codable, Sendable {
    var track: Track?
}

/// The server's analysis can also have a `route` (up to 2,400 timed positions), which no screen here uses.
public struct ActivityAnalysis: Codable, Hashable, Sendable {
    public var splits: [ActivitySplit]
    public var profile: [ProfilePoint]
}

public struct MatchedRouteHistory: Codable, Hashable, Sendable {
    public var sourceActivityId: String
    public var activities: [Activity]?
}

public struct ActivitySplit: Codable, Hashable, Sendable {
    public var distance: Double
    public var elapsedTime: Double
    public var startTime: Double
    public var endTime: Double
    public var avgHr: Int?
    public var elevationChange: Double?
}

public struct ProfilePoint: Codable, Hashable, Sendable {
    public var distance: Double
    public var time: Double
    public var altitude: Double
    public var heartRate: Int?
}

public struct BestEffort: Codable, Hashable, Sendable {
    public var type: String
    public var value: Double
    public var distance: Double
    public var elapsedTime: Double
    public var startTime: Double
    public var endTime: Double
    public var avgHr: Int?
    public var elevationChange: Double?
    public var overallRank: Int
    public var year: Int
    public var yearRank: Int
}

public struct UploadResponse: Codable, Hashable, Sendable {
    public var byteSize: Int64
    public var queued: Bool
    /// What to ask for the file with, see [KondisAPI.upload(id:)]. Servers from before it could be asked for send none.
    public var uploadId: String?
}

/// Where the server is with an uploaded activity file.
public struct ActivityUpload: Codable, Hashable, Sendable {
    /// `duplicate` when the server had the same file already.
    public var status: String
    /// Why the server could not import the file.
    public var error: String?
    public var activityId: String?
}

// MARK: - Strength summary (shown on activity cards and details)

public struct StrengthSummary: Codable, Hashable, Sendable {
    public var durationSeconds: Int
    /// Sets past the warm-up with reps done, failed ones included.
    public var workingSets: Int
    /// Every set checked off, warm-ups and failed sets included; nil from a server that predates it.
    public var setCount: Int?
    public var reps: Int
    public var volumeKg: Double
    public var recordCount: Int
    public var workoutId: String?
    public var topSets: [StrengthTopSet]
    public var records: [StrengthSummaryRecord]
    public var exercises: [StrengthSummaryLift]
    public var year: Int?
    /// "kg" or "lb" when every weighted set was entered in that unit; nil when they differ.
    public var weightUnit: String?
    public var exerciseCount: Int?

    public init(
        durationSeconds: Int,
        workingSets: Int,
        setCount: Int? = nil,
        reps: Int,
        volumeKg: Double,
        recordCount: Int,
        workoutId: String? = nil,
        topSets: [StrengthTopSet] = [],
        records: [StrengthSummaryRecord] = [],
        exercises: [StrengthSummaryLift] = [],
        year: Int? = nil,
        weightUnit: String? = nil,
        exerciseCount: Int? = nil
    ) {
        self.durationSeconds = durationSeconds
        self.workingSets = workingSets
        self.setCount = setCount
        self.reps = reps
        self.volumeKg = volumeKg
        self.recordCount = recordCount
        self.workoutId = workoutId
        self.topSets = topSets
        self.records = records
        self.exercises = exercises
        self.year = year
        self.weightUnit = weightUnit
        self.exerciseCount = exerciseCount
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        durationSeconds = try c.decode(Int.self, forKey: .durationSeconds)
        workingSets = try c.decode(Int.self, forKey: .workingSets)
        setCount = try c.decodeIfPresent(Int.self, forKey: .setCount)
        reps = try c.decode(Int.self, forKey: .reps)
        volumeKg = try c.decode(Double.self, forKey: .volumeKg)
        recordCount = try c.decode(Int.self, forKey: .recordCount)
        workoutId = try c.decodeIfPresent(String.self, forKey: .workoutId)
        topSets = try c.decode(.topSets, or: [])
        records = try c.decode(.records, or: [])
        exercises = try c.decode(.exercises, or: [])
        year = try c.decodeIfPresent(Int.self, forKey: .year)
        weightUnit = try c.decodeIfPresent(String.self, forKey: .weightUnit)
        exerciseCount = try c.decodeIfPresent(Int.self, forKey: .exerciseCount)
    }

    /// The sets to show: every set checked off, or the working sets from an older server.
    public var sets: Int { setCount ?? workingSets }
}

/// A record the workout beat, with the set that beat it.
public struct StrengthSummaryRecord: Codable, Hashable, Sendable {
    public var exerciseId: String
    public var exerciseName: String
    public var kind: String
    public var weightKg: Double
    public var reps: Int
}

/// A lift in a finished workout with its completed working sets, and where its heaviest set ranks that year.
public struct StrengthSummaryLift: Codable, Hashable, Sendable {
    public var exerciseId: String
    public var exerciseName: String
    public var equipment: String
    public var barKg: Double?
    public var sets: [StrengthSummarySet]
    public var yearRank: Int?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        exerciseId = try c.decode(String.self, forKey: .exerciseId)
        exerciseName = try c.decode(String.self, forKey: .exerciseName)
        equipment = try c.decode(String.self, forKey: .equipment)
        barKg = try c.decodeIfPresent(Double.self, forKey: .barKg)
        sets = try c.decode(.sets, or: [])
        yearRank = try c.decodeIfPresent(Int.self, forKey: .yearRank)
    }
}

public struct StrengthSummarySet: Codable, Hashable, Sendable {
    public var weightKg: Double?
    public var reps: Int
}

public struct StrengthTopSet: Codable, Hashable, Sendable {
    public var exerciseName: String
    public var weightKg: Double
    public var reps: Int
}
