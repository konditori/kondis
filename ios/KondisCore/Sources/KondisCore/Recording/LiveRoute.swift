import Foundation

/// The route the live map draws while recording. A long recording has thousands of points and gets a new one
/// every second, so only the latest stay as recorded, in [recent]; older ones settle into [settled], a line
/// with far fewer points that changes only now and then. The saved activity uses the recorded points.
public struct LiveRoute: Hashable, Sendable {
    /// The older part of the route, simplified. Ends where [recent] starts, or empty while the route is short.
    public private(set) var settled: [GeoPoint] = []
    /// The latest points as recorded, at least [recentCount] of them once there are that many: more than
    /// [courseBearing] looks back.
    public private(set) var recent: [TrackPoint] = []
    /// How many recorded points the route covers.
    public private(set) var count = 0

    public static let recentCount = 60
    /// This many points settle at a time.
    static let settleCount = 100
    /// How far (metres) the settled line may be from a point it leaves out, well within the drawn line's width
    /// at the zoom the map follows with.
    static let tolerance = 1.0

    public init() {}

    /// Brings the route up to [points], the recording so far: usually a few more than last time, or fewer when
    /// a new recording has begun.
    public mutating func update(to points: [TrackPoint]) {
        if points.count < count { self = LiveRoute() }
        for point in points[count...] {
            recent.append(point)
            if recent.count > Self.recentCount + Self.settleCount { settle() }
        }
        count = points.count
    }

    private mutating func settle() {
        // The last settled point stays in the recent part too, so the two lines meet.
        let line = simplifiedLine(recent[...Self.settleCount].map {
            GeoPoint(latitude: $0.latitude, longitude: $0.longitude)
        }, tolerance: Self.tolerance)
        settled.append(contentsOf: settled.isEmpty ? line[...] : line.dropFirst())
        recent.removeFirst(Self.settleCount)
    }
}

/// [points] without those closer than [tolerance] metres to the line through the ones that are left
/// (Douglas-Peucker). Keeps the first and the last.
func simplifiedLine(_ points: [GeoPoint], tolerance: Double) -> [GeoPoint] {
    guard points.count > 2, let first = points.first else { return points }
    // Over a short stretch the earth is flat enough to measure in metres from its first point.
    let metersPerDegree = 6_371_000.0 * .pi / 180
    let longitudeScale = metersPerDegree * cos(first.latitude * .pi / 180)
    let flat = points.map { point in
        let longitude = shortestTurn(from: first.longitude, to: point.longitude)
        return SIMD2(longitude * longitudeScale, (point.latitude - first.latitude) * metersPerDegree)
    }
    var kept = Set([0, points.count - 1])
    var spans = [(0, points.count - 1)]
    while let (start, end) = spans.popLast() {
        var farthest = start, distance = tolerance
        for index in start + 1 ..< max(start + 1, end) {
            let candidate = distanceToSegment(flat[index], flat[start], flat[end])
            if candidate > distance { (farthest, distance) = (index, candidate) }
        }
        if farthest > start {
            kept.insert(farthest)
            spans += [(start, farthest), (farthest, end)]
        }
    }
    return kept.sorted().map { points[$0] }
}

private func distanceToSegment(_ point: SIMD2<Double>, _ start: SIMD2<Double>, _ end: SIMD2<Double>) -> Double {
    let line = end - start, offset = point - start
    let length = (line * line).sum()
    let along = length > 0 ? min(1, max(0, (line * offset).sum() / length)) : 0
    let gap = offset - along * line
    return (gap * gap).sum().squareRoot()
}
