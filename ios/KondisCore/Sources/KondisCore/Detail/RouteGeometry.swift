import Foundation

/// A latitude and longitude in degrees, free of MapKit so the geometry can be tested anywhere. Also the API's
/// `{latitude, longitude}` object: where an activity or a strength workout took place.
public struct GeoPoint: Codable, Hashable, Sendable {
    public var latitude: Double
    public var longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

/// The part of the map to show: a center and the degrees of latitude and longitude around it.
public struct GeoRegion: Hashable, Sendable {
    public var center: GeoPoint
    public var latitudeDelta: Double
    public var longitudeDelta: Double
}

public enum RouteGeometry {
    /// A GeoJSON track's points, skipping any that are not a valid [longitude, latitude] pair.
    public static func points(_ track: Track?) -> [GeoPoint] {
        (track?.coordinates ?? []).compactMap { coordinate in
            guard coordinate.count >= 2 else { return nil }
            let latitude = coordinate[1], longitude = coordinate[0]
            guard latitude.isFinite, longitude.isFinite, (-90 ... 90).contains(latitude),
                  (-180 ... 180).contains(longitude)
            else { return nil }
            return GeoPoint(latitude: latitude, longitude: longitude)
        }
    }

    /// The region that fits [points] with [padding] (a fraction of the route's size) on every side, and never
    /// tighter than [minimumDelta] degrees, so a single point or a short loop is not zoomed past the street.
    public static func region(fitting points: [GeoPoint], padding: Double = 0.15, minimumDelta: Double = 0.004) -> GeoRegion? {
        guard let first = points.first else { return nil }
        var minLatitude = first.latitude, maxLatitude = first.latitude
        var minLongitude = first.longitude, maxLongitude = first.longitude
        for point in points.dropFirst() {
            minLatitude = min(minLatitude, point.latitude)
            maxLatitude = max(maxLatitude, point.latitude)
            minLongitude = min(minLongitude, point.longitude)
            maxLongitude = max(maxLongitude, point.longitude)
        }
        let latitudeSpan = maxLatitude - minLatitude
        let longitudeSpan = maxLongitude - minLongitude
        return GeoRegion(
            center: GeoPoint(latitude: (minLatitude + maxLatitude) / 2, longitude: (minLongitude + maxLongitude) / 2),
            latitudeDelta: min(180, max(minimumDelta, latitudeSpan * (1 + 2 * padding))),
            longitudeDelta: min(360, max(minimumDelta, longitudeSpan * (1 + 2 * padding)))
        )
    }

    /// At most [limit] evenly spaced points of [points], first and last kept, so a long ride does not hand
    /// MapKit tens of thousands of vertices.
    public static func simplified(_ points: [GeoPoint], limit: Int = 2000) -> [GeoPoint] {
        ElevationChartData.downsample(points, limit: limit)
    }
}
