import Foundation
import Testing
@testable import KondisCore

struct FormattingTests {
    private let en = Locale(identifier: "en_US")

    @Test func distance() {
        #expect(formatDistance(nil, units: .metric) == "—")
        #expect(formatDistance(5000, units: .metric, locale: en) == "5.00 km")
        #expect(formatDistance(12345, units: .metric, locale: en) == "12.3 km")
        #expect(formatDistance(1609.344, units: .imperial, locale: en) == "1.00 mi")
    }

    @Test func elevation() {
        #expect(formatElevation(123.4, units: .metric) == "123 m")
        #expect(formatElevation(100, units: .imperial) == "328 ft")
    }

    @Test func duration() {
        #expect(formatDuration(nil) == "—")
        #expect(formatDuration(59) == "0:59")
        #expect(formatDuration(3661) == "1:01:01")
        #expect(formatDuration(-5) == "0:00")
    }

    @Test func pace() {
        #expect(formatPace(1000.0 / 300, units: .metric) == "5:00 /km")
        #expect(formatPace(1.0, units: .metric, swim: true) == "1:40 /100m")
        #expect(formatPace(0, units: .metric) == "—")
    }

    @Test func speed() {
        #expect(formatSpeed(10, units: .metric, locale: en) == "36.0 km/h")
        #expect(formatSpeed(10, units: .imperial, locale: en) == "22.4 mph")
    }

    @Test func sportLabels() {
        #expect(sportLabel("trail_run") == "Trail Run")
        #expect(sportLabel("e_bike") == "E-bike")
        #expect(sportLabel("hiit") == "HIIT")
    }

    @Test func defaultTitles() {
        let utc = TimeZone(identifier: "UTC")!
        let morning = KondisDate.parse("2026-03-01T07:00:00Z")!
        #expect(defaultWorkoutTitle(sport: "run", startedAt: morning, timeZone: utc) == "Morning Run")
        let night = KondisDate.parse("2026-03-01T23:00:00.000Z")!
        #expect(defaultWorkoutTitle(sport: "kayak", startedAt: night, timeZone: utc) == "Night Workout")
    }

    @Test func unitSystemAccountNames() {
        #expect(UnitSystem.fromAccount("imperial") == .imperial)
        #expect(UnitSystem.fromAccount("furlongs") == nil)
        #expect(UnitSystem.metric.account == "metric")
    }
}
