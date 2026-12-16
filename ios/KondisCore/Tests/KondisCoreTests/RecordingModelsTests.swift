import Foundation
import Testing
@testable import KondisCore

struct RecordingModelsTests {
    private let time = Date(timeIntervalSince1970: 1_786_600_800) // 2026-08-13T06:00:00Z

    @Test func haversineDistanceIsStableForShortWorkoutSegments() {
        let start = TrackPoint(latitude: 57.7000, longitude: 11.9000, recordedAt: time, accuracyMeters: 3)
        let end = TrackPoint(latitude: 57.7010, longitude: 11.9000, recordedAt: time + 30, accuracyMeters: 3)

        #expect(abs(distanceMeters(from: start, to: end) - 111.2) <= 0.5)
    }

    @Test func shortestTurnTakesTheShortWayRound() {
        #expect(shortestTurn(from: 350, to: 10) == 20)
        #expect(shortestTurn(from: 10, to: 350) == -20)
        #expect(shortestTurn(from: 0, to: 180) == -180)
        #expect(shortestTurn(from: -90, to: 90) == -180)
    }

    @Test func offsetCoordinateMovesAlongTheBearing() {
        let north = offsetCoordinate(fromLatitude: 57.7, longitude: 11.9, bearing: 0, meters: 111.2)
        #expect(abs(north.latitude - 57.701) < 0.00001)
        #expect(abs(north.longitude - 11.9) < 0.0000001)
        let east = offsetCoordinate(fromLatitude: 0, longitude: 179.9999, bearing: 90, meters: 1000)
        #expect(east.longitude < -179.99)
    }

    @Test func trackIsInGeoJSONOrder() {
        let state = RecordingState(points: [
            TrackPoint(latitude: 57.7, longitude: 11.9, recordedAt: time, accuracyMeters: 3),
        ])
        #expect(state.track == Track(type: "LineString", coordinates: [[11.9, 57.7]]))
    }

    @Test func averageSpeedNeedsElapsedTime() {
        #expect(RecordingState(elapsedSeconds: 0, distanceMeters: 100).averageSpeedMetersPerSecond == nil)
        #expect(RecordingState(elapsedSeconds: 50, distanceMeters: 100).averageSpeedMetersPerSecond == 2)
    }
}

struct RecordingModeTests {
    @Test func activeRecordingModesStayOnRecordingRoute() {
        #expect(RecordingMode.recording.isActive)
        #expect(RecordingMode.paused.isActive)
        #expect(RecordingMode.saving.isActive)
    }

    @Test func inactiveModesCanLeaveRecordingRoute() {
        #expect(!RecordingMode.idle.isActive)
        #expect(!RecordingMode.saved.isActive)
        #expect(!RecordingMode.error.isActive)
    }

    @Test func modesKeepTheAndroidNames() {
        #expect(RecordingMode.allCases.map(\.rawValue) == ["Idle", "Recording", "Paused", "Saving", "Saved", "Error"])
    }
}

struct RecordingSportsTests {
    @Test func searchSplitsPopularFromTheRestSortedByLabel() {
        let all = RecordSports.search("")
        #expect(all.common == RecordSports.common)
        #expect(!all.more.contains("run"))
        #expect(all.more == all.more.sorted { sportLabel($0) < sportLabel($1) })
        #expect(all.common.count + all.more.count == Set(RecordSports.all + RecordSports.common).count)
    }

    @Test func searchMatchesLabelsIgnoringCase() {
        let result = RecordSports.search("  SKI ")
        #expect(result.common.isEmpty)
        #expect(result.more.contains("alpine_ski"))
        #expect(result.more.contains("cross_country_ski"))
        #expect(!result.more.contains("run"))
        #expect(RecordSports.search("zzz").common.isEmpty && RecordSports.search("zzz").more.isEmpty)
    }

    @Test func ridesShowSpeed() {
        #expect(RecordSports.isRide("gravel_ride"))
        #expect(!RecordSports.isRide("run"))
        #expect(RecordSports.isVehicular("e_mountain_bike_ride"))
        #expect(RecordSports.isVehicular("kayaking"))
        #expect(!RecordSports.isVehicular("hike"))
    }
}
