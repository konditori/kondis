import Foundation

// The recording state and the geometry behind the live screen: distance, direction of travel and pace,
// as the Android client's app.kondis.recording.RecordingModels has them.

public enum RecordingMode: String, CaseIterable, Codable, Hashable, Sendable {
    case idle = "Idle"
    case recording = "Recording"
    case paused = "Paused"
    case saving = "Saving"
    case saved = "Saved"
    case error = "Error"

    /// While recording, paused or reviewing the finished activity, the record screen is the only screen.
    public var isActive: Bool {
        switch self {
        case .recording, .paused, .saving: true
        case .idle, .saved, .error: false
        }
    }
}

public struct TrackPoint: Hashable, Sendable {
    public var latitude: Double
    public var longitude: Double
    public var altitude: Double?
    public var recordedAt: Date
    public var accuracyMeters: Float
    /// GPS course over ground, only kept while moving fast enough for it to mean something.
    public var bearingDegrees: Float?

    /// Below this speed (m/s) the GPS course is noise.
    public static let minBearingSpeed = 1.2

    public init(
        latitude: Double,
        longitude: Double,
        altitude: Double? = nil,
        recordedAt: Date,
        accuracyMeters: Float,
        bearingDegrees: Float? = nil
    ) {
        self.latitude = latitude
        self.longitude = longitude
        self.altitude = altitude
        self.recordedAt = recordedAt
        self.accuracyMeters = accuracyMeters
        self.bearingDegrees = bearingDegrees
    }
}

public struct RecordingState: Hashable, Sendable {
    public var mode: RecordingMode
    public var startedAt: Date?
    public var elapsedSeconds: Int64
    public var distanceMeters: Double
    public var points: [TrackPoint]
    public var errorMessage: String?
    /// The sport chosen when the recording started, so a recording restored after the app was killed still
    /// saves as that sport.
    public var sport: String
    /// Names the live activity that followers see, so a recording restored after the app was killed goes on in it.
    /// Nil in recordings from app versions that did not keep it.
    public var liveSessionId: String?

    public init(
        mode: RecordingMode = .idle,
        startedAt: Date? = nil,
        elapsedSeconds: Int64 = 0,
        distanceMeters: Double = 0,
        points: [TrackPoint] = [],
        errorMessage: String? = nil,
        sport: String = "run",
        liveSessionId: String? = nil
    ) {
        self.mode = mode
        self.startedAt = startedAt
        self.elapsedSeconds = elapsedSeconds
        self.distanceMeters = distanceMeters
        self.points = points
        self.errorMessage = errorMessage
        self.sport = sport
        self.liveSessionId = liveSessionId
    }

    public var hasLocation: Bool { !points.isEmpty }
}

private func radians(_ degrees: Double) -> Double { degrees * .pi / 180 }
private func degrees(_ radians: Double) -> Double { radians * 180 / .pi }

private let earthRadius = 6_371_000.0

/// Great-circle (haversine) distance in metres.
public func distanceMeters(from: TrackPoint, to: TrackPoint) -> Double {
    let latitudeDelta = radians(to.latitude - from.latitude)
    let longitudeDelta = radians(to.longitude - from.longitude)
    let a = sin(latitudeDelta / 2) * sin(latitudeDelta / 2) +
        cos(radians(from.latitude)) * cos(radians(to.latitude)) *
        sin(longitudeDelta / 2) * sin(longitudeDelta / 2)
    return earthRadius * 2 * atan2(a.squareRoot(), (1 - a).squareRoot())
}

/// Direction of travel in degrees clockwise from north, or nil when the track cannot tell yet. Prefers the
/// GPS course; otherwise uses the line from the last point at least [minDistanceMeters] back, which smooths
/// out jitter.
public func courseBearing(_ points: [TrackPoint], minDistanceMeters: Double = 8, maxLookback: Int = 30) -> Float? {
    guard let latest = points.last else { return nil }
    if let bearing = latest.bearingDegrees { return bearing }
    let lastIndex = points.count - 1
    let oldest = max(0, lastIndex - maxLookback)
    guard lastIndex - 1 >= oldest else { return nil }
    for index in stride(from: lastIndex - 1, through: oldest, by: -1) {
        let candidate = points[index]
        if distanceMeters(from: candidate, to: latest) >= minDistanceMeters {
            return initialBearing(from: candidate, to: latest)
        }
    }
    return nil
}

public func initialBearing(from: TrackPoint, to: TrackPoint) -> Float {
    let fromLatitude = radians(from.latitude)
    let toLatitude = radians(to.latitude)
    let longitudeDelta = radians(to.longitude - from.longitude)
    let y = sin(longitudeDelta) * cos(toLatitude)
    let x = cos(fromLatitude) * sin(toLatitude) - sin(fromLatitude) * cos(toLatitude) * cos(longitudeDelta)
    return Float((degrees(atan2(y, x)) + 360).truncatingRemainder(dividingBy: 360))
}

/// Whole seconds from [from] to [to], rounded down like java.time's Duration.getSeconds.
func wholeSeconds(from: Date, to: Date) -> Int64 {
    Int64(to.timeIntervalSince(from).rounded(.down))
}

extension RecordingState {
    /// Average speed over roughly the last [windowSeconds] of the track. A single one-second segment swings by
    /// a minute per kilometre on ordinary GPS noise. The window uses straight-line distance, so a fix that
    /// jumps sideways and back doesn't count twice; over ~15 s the shortcut through a bend is small.
    public func recentSpeedMetersPerSecond(windowSeconds: Int64 = 15, now: Date = Date()) -> Double? {
        guard points.count >= 2, let latest = points.last else { return nil }
        // No fix for a while means the athlete has stopped; a stale pace would mislead.
        if wholeSeconds(from: latest.recordedAt, to: now) > windowSeconds { return nil }
        var index = points.count - 2
        while index > 0, wholeSeconds(from: points[index].recordedAt, to: latest.recordedAt) < windowSeconds {
            index -= 1
        }
        let seconds = latest.recordedAt.timeIntervalSince(points[index].recordedAt)
        return seconds > 0 ? KondisCore.distanceMeters(from: points[index], to: latest) / seconds : nil
    }

    /// Average speed over the whole recording, shown while paused, when live pace means nothing.
    public var averageSpeedMetersPerSecond: Double? {
        elapsedSeconds > 0 ? distanceMeters / Double(elapsedSeconds) : nil
    }

    /// The recorded line as GeoJSON order ([longitude, latitude]), for route previews.
    public var track: Track {
        Track(type: "LineString", coordinates: points.map { [$0.longitude, $0.latitude] })
    }
}

/// Signed smallest rotation from [from] to [to], in degrees within -180..<180.
public func shortestTurn(from: Double, to: Double) -> Double {
    let delta = (to - from).truncatingRemainder(dividingBy: 360)
    return (delta + 540).truncatingRemainder(dividingBy: 360) - 180
}

/// The point [meters] from ([latitude], [longitude]) in direction [bearing] (degrees from north).
public func offsetCoordinate(
    fromLatitude latitude: Double,
    longitude: Double,
    bearing: Double,
    meters: Double
) -> (latitude: Double, longitude: Double) {
    let angular = meters / earthRadius
    let course = radians(bearing)
    let startLatitude = radians(latitude)
    let startLongitude = radians(longitude)
    let endLatitude = asin(sin(startLatitude) * cos(angular) + cos(startLatitude) * sin(angular) * cos(course))
    let endLongitude = startLongitude + atan2(
        sin(course) * sin(angular) * cos(startLatitude),
        cos(angular) - sin(startLatitude) * sin(endLatitude)
    )
    let normalizedLongitude = (degrees(endLongitude) + 540).truncatingRemainder(dividingBy: 360) - 180
    return (degrees(endLatitude), normalizedLongitude)
}
