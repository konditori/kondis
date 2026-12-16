import Foundation
import Testing
@testable import KondisCore

struct CourseAndPaceTests {
    private let start = Date(timeIntervalSince1970: 1_786_600_800) // 2026-08-13T06:00:00Z

    // About 1.1 m per 0.00001 degrees of latitude.
    private func point(_ latitude: Double, _ longitude: Double, _ second: Double, bearing: Float? = nil) -> TrackPoint {
        TrackPoint(
            latitude: latitude,
            longitude: longitude,
            recordedAt: start + second,
            accuracyMeters: 3,
            bearingDegrees: bearing
        )
    }

    @Test func headingEastAlongAParallelIsAbout90Degrees() throws {
        let points = [point(57.7, 11.9, 0), point(57.7, 11.9002, 4)]

        #expect(abs(try #require(courseBearing(points)) - 90) <= 0.5)
    }

    @Test func headingIgnoresPointsCloserThanTheMinimumDistance() throws {
        let points = [
            point(57.7, 11.9, 0),
            // 20 m north, then a 2 m sideways wobble that should not decide the heading.
            point(57.70018, 11.9, 6),
            point(57.70018, 11.90003, 7),
        ]

        #expect(abs(try #require(courseBearing(points)) - 6) <= 3)
    }

    @Test func gpsCourseWinsOverTheComputedLine() {
        let points = [point(57.7, 11.9, 0), point(57.7, 11.9002, 4, bearing: 181)]

        #expect(courseBearing(points) == 181)
    }

    @Test func noHeadingUntilTheAthleteHasMoved() {
        #expect(courseBearing([point(57.7, 11.9, 0), point(57.70001, 11.9, 1)]) == nil)
        #expect(courseBearing([point(57.7, 11.9, 0)]) == nil)
        #expect(courseBearing([]) == nil)
    }

    @Test func paceAveragesTheLastWindowInsteadOfOneSegment() throws {
        // 20 s at a steady 3 m/s, except one noisy fix that jumps ahead.
        let points = (0 ... 20).map { second in
            let metres = Double(second) * 3 + (second == 19 ? 6 : 0)
            return point(57.7 + metres / 111_195, 11.9, Double(second))
        }
        let state = RecordingState(mode: .recording, points: points)

        let speed = try #require(state.recentSpeedMetersPerSecond(windowSeconds: 15, now: start + 20))

        #expect(abs(speed - 3) <= 0.05)
    }

    @Test func paceIsUnknownOnceFixesStopArriving() {
        let points = [point(57.7, 11.9, 0), point(57.70003, 11.9, 1)]
        let state = RecordingState(mode: .recording, points: points)

        #expect(state.recentSpeedMetersPerSecond(windowSeconds: 15, now: start + 60) == nil)
    }

    @Test func paceNeedsTwoPoints() {
        let state = RecordingState(mode: .recording, points: [point(57.7, 11.9, 0)])
        #expect(state.recentSpeedMetersPerSecond(now: start) == nil)
    }
}
