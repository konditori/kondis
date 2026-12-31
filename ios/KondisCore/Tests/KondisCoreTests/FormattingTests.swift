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
        for sport in ["virtual_ride", "mountain_bike_ride", "gravel_ride", "e_bike_ride", "e_mountain_bike_ride"] {
            #expect(defaultWorkoutTitle(sport: sport, startedAt: morning, timeZone: utc) == "Morning Ride")
        }
        let night = KondisDate.parse("2026-03-01T23:00:00.000Z")!
        #expect(defaultWorkoutTitle(sport: "kayak", startedAt: night, timeZone: utc) == "Night Workout")
    }

    /// Formatters are shared, so each text must still follow its own locale, zone and layout.
    @Test func datesKeepTheirLocaleZoneAndLayout() throws {
        let sv = Locale(identifier: "sv_SE")
        let utc = try #require(TimeZone(identifier: "UTC"))
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let evening = "2026-03-01T20:15:00.000Z"
        for _ in 0 ..< 2 {
            #expect(formatDate(evening, locale: en, timeZone: utc) == "Mar 1, 2026")
            #expect(formatDate(evening, locale: en, timeZone: tokyo) == "Mar 2, 2026")
            #expect(formatDate(evening, locale: sv, timeZone: utc) == "1 mars 2026")
            #expect(formatDate(evening, template: "dMMM", locale: en, timeZone: utc) == "Mar 1")
            #expect(formatDate(evening, template: "MMMyyyy", locale: en, timeZone: utc) == "Mar 2026")
            #expect(formatWeekdayDate(evening, locale: en, timeZone: tokyo) == "Mon Mar 2, 2026")
            #expect(formatDateTime(evening, locale: sv, timeZone: utc).hasSuffix("20:15"))
        }
        #expect(formatDate("soon", locale: en, timeZone: utc) == "soon")
        #expect(formatWeekdayDate("soon", locale: en, timeZone: utc) == "soon")
    }

    /// What the shared formatters write is what a formatter made for the text writes, from many threads at once.
    @Test func sharedFormattersMatchFreshOnes() async throws {
        let zones = try ["UTC", "Europe/Stockholm", "Asia/Kolkata"].map { try #require(TimeZone(identifier: $0)) }
        let start = try #require(KondisDate.parse("2025-10-20T21:40:00.000Z"))
        await withTaskGroup(of: Void.self) { group in
            for worker in 0 ..< 8 {
                group.addTask {
                    for step in 0 ..< 60 {
                        let date = start.addingTimeInterval(Double(step * 31 + worker) * 3600)
                        let locale = Locale(identifier: ["en_US", "sv_SE", "en_GB"][step % 3])
                        let zone = zones[worker % 3]
                        let fresh = DateFormatter()
                        fresh.locale = locale
                        fresh.timeZone = zone
                        fresh.dateStyle = .medium
                        fresh.timeStyle = .short
                        let instant = KondisDate.string(from: date)
                        #expect(formatDateTime(instant, locale: locale, timeZone: zone) == fresh.string(from: date))
                        fresh.setLocalizedDateFormatFromTemplate("yMMMd")
                        #expect(
                            formatDate(date, template: "yMMMd", locale: locale, timeZone: zone) == fresh.string(from: date)
                        )
                    }
                }
            }
        }
    }

    @Test func unitSystemAccountNames() {
        #expect(UnitSystem.fromAccount("imperial") == .imperial)
        #expect(UnitSystem.fromAccount("furlongs") == nil)
        #expect(UnitSystem.metric.account == "metric")
    }
}
