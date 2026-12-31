import Foundation

/// A point of a route preview.
public struct RoutePreviewPoint: Hashable, Sendable {
    public var longitude: Double
    public var latitude: Double
}

/// The geometry a static route map draws: the track's usable points, thinned to what a card can show, and the
/// box the map must frame.
public struct RoutePreviewGeometry: Hashable, Sendable {
    /// Web Mercator stops here; a map cannot show the poles.
    public static let maxLatitude = 85.05112878
    /// More points than this make no visible difference on a card.
    public static let maxPoints = 600

    public var route: [RoutePreviewPoint]

    public init(track: Track, maxPoints: Int = Self.maxPoints) {
        route = ElevationChartData.downsample(track.coordinates.compactMap(Self.point), limit: maxPoints)
    }

    /// The smallest box around the route, or nil when it has no points.
    public var bounds: (minLongitude: Double, minLatitude: Double, maxLongitude: Double, maxLatitude: Double)? {
        guard let first = route.first else { return nil }
        var box = (first.longitude, first.latitude, first.longitude, first.latitude)
        for point in route.dropFirst() {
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
