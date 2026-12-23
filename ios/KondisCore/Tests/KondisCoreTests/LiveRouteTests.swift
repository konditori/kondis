import Foundation
import Testing
@testable import KondisCore

struct LiveRouteTests {
    /// A winding route with a metre or two of GPS noise, about three metres a second.
    private func points(_ count: Int) -> [TrackPoint] {
        var seed: UInt64 = 7
        func noise() -> Double {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return (Double(seed >> 40) / Double(1 << 24) - 0.5) * 3 / 111_195
        }
        var latitude = 57.7, longitude = 11.9
        return (0 ..< count).map { index in
            let course = sin(Double(index) / 40) * 2 + Double(index) / 900
            latitude += cos(course) * 3 / 111_195
            longitude += sin(course) * 3 / 111_195 / cos(latitude * .pi / 180)
            return TrackPoint(
                latitude: latitude + noise(),
                longitude: longitude + noise(),
                recordedAt: Date(timeIntervalSince1970: Double(index)),
                accuracyMeters: 3
            )
        }
    }

    private func line(_ route: LiveRoute) -> [GeoPoint] {
        route.settled.dropLast() + route.recent.map { GeoPoint(latitude: $0.latitude, longitude: $0.longitude) }
    }

    /// How far [point] is from the nearest part of [line], in metres.
    private func distance(_ point: TrackPoint, to line: [GeoPoint]) -> Double {
        let scale = 111_195 * cos(point.latitude * .pi / 180)
        let flat = line.map { (x: ($0.longitude - point.longitude) * scale, y: ($0.latitude - point.latitude) * 111_195) }
        return zip(flat, flat.dropFirst()).map { start, end in
            let dx = end.x - start.x, dy = end.y - start.y
            let length = dx * dx + dy * dy
            let along = length > 0 ? min(1, max(0, -(start.x * dx + start.y * dy) / length)) : 0
            return hypot(start.x + along * dx, start.y + along * dy)
        }.min() ?? .infinity
    }

    @Test func aShortRouteIsDrawnAsRecorded() {
        let points = points(160)
        var route = LiveRoute()
        for count in 0 ... 160 { route.update(to: Array(points.prefix(count))) }
        #expect(route.settled.isEmpty)
        #expect(route.recent == points)
    }

    @Test func aLongRouteStaysCloseToThePointsWithFarFewer() {
        let points = points(1500)
        var route = LiveRoute()
        for count in 0 ... points.count {
            let settled = route.settled
            route.update(to: Array(points.prefix(count)))
            #expect(route.count == count)
            #expect(route.recent.count <= 160)
            // What has settled stays, and meets the recent part.
            #expect(route.settled.starts(with: settled))
            if let joint = route.settled.last {
                #expect(joint == GeoPoint(latitude: route.recent[0].latitude, longitude: route.recent[0].longitude))
                #expect(route.recent.count > LiveRoute.recentCount)
            }
            #expect(courseBearing(route.recent) == courseBearing(Array(points.prefix(count))))
        }
        let line = line(route)
        #expect(line.count < points.count / 2)
        #expect(line.first == GeoPoint(latitude: points[0].latitude, longitude: points[0].longitude))
        #expect(route.recent.last == points.last)
        for point in points { #expect(distance(point, to: line) < LiveRoute.tolerance + 0.01) }
    }

    @Test func aRestoredRouteEqualsOneThatGrew() {
        let points = points(1234)
        var grown = LiveRoute()
        for count in 0 ... points.count { grown.update(to: Array(points.prefix(count))) }
        var restored = LiveRoute()
        restored.update(to: points)
        #expect(restored == grown)
    }

    @Test func aNewRecordingStartsANewRoute() {
        var route = LiveRoute()
        route.update(to: points(500))
        route.update(to: [])
        #expect(route == LiveRoute())
        route.update(to: points(2))
        #expect(route.recent.count == 2)
        #expect(route.settled.isEmpty)
    }

    @Test func simplifyingKeepsCornersEndsAndLoops() {
        let corner = [(0.0, 0.0), (0.0, 0.001), (0.0, 0.002), (0.001, 0.002), (0.002, 0.002)]
            .map { GeoPoint(latitude: $0.0, longitude: $0.1) }
        #expect(simplifiedLine(corner, tolerance: 1) == [corner[0], corner[2], corner[4]])
        // Ends where it starts, so every point is measured from one place.
        let loop = Array(corner[...2]) + [corner[0]]
        #expect(simplifiedLine(loop, tolerance: 1) == [corner[0], corner[2], corner[0]])
        #expect(simplifiedLine([corner[0]], tolerance: 1) == [corner[0]])
        #expect(simplifiedLine(Array(repeating: corner[0], count: 9), tolerance: 1).count == 2)
        // Across the date line.
        let pacific = [179.999, 180, -179.999].map { GeoPoint(latitude: 0, longitude: $0) }
        #expect(simplifiedLine(pacific, tolerance: 1) == [pacific[0], pacific[2]])
    }
}
