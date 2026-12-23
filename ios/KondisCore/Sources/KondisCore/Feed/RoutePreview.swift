import Foundation

/// A point of a route preview.
public struct RoutePreviewPoint: Hashable, Sendable {
    public var longitude: Double
    public var latitude: Double

    public init(longitude: Double, latitude: Double) {
        self.longitude = longitude
        self.latitude = latitude
    }
}

/// The geometry a static route map draws: the track's usable points, thinned to what a card can show, and the
/// box the map must frame.
public struct RoutePreviewGeometry: Hashable, Sendable {
    /// Web Mercator stops here; a map cannot show the poles.
    public static let maxLatitude = 85.05112878
    /// More points than this make no visible difference on a card.
    public static let maxPoints = 600

    public var route: [RoutePreviewPoint]
    public var currentLocation: RoutePreviewPoint?

    public init(track: Track, currentLocation: [Double]? = nil, maxPoints: Int = Self.maxPoints) {
        route = downsampleRoutePoints(track.coordinates.compactMap(Self.point), maxPoints: maxPoints)
        self.currentLocation = currentLocation.flatMap(Self.point)
    }

    /// Every point the map must show.
    public var framedPoints: [RoutePreviewPoint] { route + (currentLocation.map { [$0] } ?? []) }

    public var isEmpty: Bool { framedPoints.isEmpty }

    /// The smallest box around [framedPoints], or nil when there are none.
    public var bounds: (minLongitude: Double, minLatitude: Double, maxLongitude: Double, maxLatitude: Double)? {
        let points = framedPoints
        guard let first = points.first else { return nil }
        var box = (first.longitude, first.latitude, first.longitude, first.latitude)
        for point in points.dropFirst() {
            box.0 = min(box.0, point.longitude)
            box.1 = min(box.1, point.latitude)
            box.2 = max(box.2, point.longitude)
            box.3 = max(box.3, point.latitude)
        }
        return box
    }

    /// Identifies a rendering of this geometry, for the snapshot cache.
    public var cacheKey: String {
        var hasher = StableHasher()
        for point in route {
            hasher.combine(point.longitude)
            hasher.combine(point.latitude)
        }
        if let currentLocation {
            hasher.combine(currentLocation.longitude)
            hasher.combine(currentLocation.latitude)
        }
        return "\(route.count)-\(hasher.value)"
    }

    /// A GeoJSON position ([longitude, latitude, …]) as a point on the map, or nil when it is not finite.
    static func point(_ coordinate: [Double]) -> RoutePreviewPoint? {
        guard coordinate.count >= 2, coordinate[0].isFinite, coordinate[1].isFinite else { return nil }
        return RoutePreviewPoint(
            longitude: min(max(coordinate[0], -180), 180),
            latitude: min(max(coordinate[1], -maxLatitude), maxLatitude)
        )
    }
}

/// Keeps [maxPoints] evenly spaced points of [points], first and last included.
public func downsampleRoutePoints<T>(_ points: [T], maxPoints: Int) -> [T] {
    guard points.count > maxPoints, maxPoints > 1 else { return points }
    let step = Double(points.count - 1) / Double(maxPoints - 1)
    return (0 ..< maxPoints).map { points[min(points.count - 1, Int((Double($0) * step).rounded(.down)))] }
}

/// FNV-1a over the bits of doubles: stable across launches, unlike Hasher.
private struct StableHasher {
    var value: UInt64 = 0xCBF2_9CE4_8422_2325

    mutating func combine(_ number: Double) {
        var bits = number.bitPattern
        for _ in 0 ..< 8 {
            value ^= bits & 0xFF
            value = value &* 0x0000_0100_0000_01B3
            bits >>= 8
        }
    }
}
