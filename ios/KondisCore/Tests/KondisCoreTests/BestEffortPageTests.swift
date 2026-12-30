import Foundation
import Testing
@testable import KondisCore

/// What best efforts and matched routes keep from a load must be what the screens worked out on every redraw before.
struct BestEffortPageTests {
    private static let zones = ["UTC", "Europe/Stockholm", "Pacific/Auckland", "America/St_Johns"]
        .map { TimeZone(identifier: $0)! }

    /// Starts as the server writes them and as it should not: without a fraction, with an offset, and no date at all.
    private static func start(_ index: Int, _ random: inout some RandomNumberGenerator) -> String {
        let date = Date(timeIntervalSince1970: Double(Int.random(in: 0 ..< 1_800_000_000, using: &random)))
        let whole = KondisDate.wholeSecondString(from: date)
        return switch index % 12 {
        case 0: whole
        case 1: whole.replacingOccurrences(of: "Z", with: "+02:00")
        case 2: ["", "yesterday", "2026-02-30T07:00:00.000Z", "2026-13-01T00:00:00Z", "2026-01-01"].randomElement(using: &random)!
        // Several at the same moment, whose order must stay.
        case 3, 4: "2026-01-01T00:00:00.000Z"
        // Around the turn of a year, which comes at another moment in each zone.
        case 5, 6: String(format: "20%02d-12-31T%02d:30:00.000Z", index % 27, Int.random(in: 0 ..< 24, using: &random))
        default: KondisDate.string(from: date)
        }
    }

    @Test(arguments: [0, 1, 7, 400]) func aPageShowsWhatTheHistorySays(count: Int) throws {
        var random = SystemRandomNumberGenerator()
        var efforts: [BestEffortHistoryEffort] = []
        for index in 0 ..< count {
            let rank = (index * 7) % count + 1
            efforts.append(BestEffortHistoryEffort(
                activityId: "a\(index)", activityName: nil, sport: "run", startedAt: Self.start(index, &random),
                elapsedTime: 1500, value: Double(index), overallRank: rank,
                year: 2020 + index % 5, yearRank: index / 5 + 1
            ))
        }
        var history = try JSONDecoder().decode(
            BestEffortHistory.self,
            from: Data(#"{"sport":"run","type":"5k","valueKind":"duration","higherIsBetter":false}"#.utf8)
        )
        history.efforts = efforts
        let page = BestEffortPage(history)
        #expect(page.podium == BestEffortText.podium(efforts))
        #expect(page.years == BestEffortText.years(efforts))
        #expect(page.points == ProgressChartMath.points(efforts))
        #expect(page.charted == ProgressChartMath.charted(efforts).map(\.activityId))
        for (index, effort) in efforts.enumerated() {
            let zone = Self.zones[index % Self.zones.count]
            let locale = Locale(identifier: index % 3 == 0 ? "sv" : "en_US")
            #expect(page.day(effort, template: "dMMM", locale: locale, timeZone: zone)
                == formatDate(effort.startedAt, template: "dMMM", locale: locale, timeZone: zone))
        }
    }

    @Test func aRouteFollowsTheTimeZone() {
        var random = SystemRandomNumberGenerator()
        var activities: [Activity] = []
        for index in 0 ..< 200 {
            let speed: Double? = index % 9 == 0 ? nil : Double(index % 40)
            activities.append(Activity(
                id: "a\(index)", sport: "ride", startedAt: Self.start(index, &random),
                metrics: ActivityMetrics(elapsedTime: 1000, avgSpeed: speed)
            ))
        }
        let history = MatchedRouteHistory(sourceActivityId: "a3", activities: activities)
        let calendars = Self.zones.map { zone in
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = zone
            return calendar
        }
        var route = MatchedRouteEfforts(history: history, calendar: calendars[0])
        for calendar in calendars + calendars {
            route = route.by(calendar)
            #expect(route == MatchedRouteEfforts(history: history, calendar: calendar))
            #expect(route.by(calendar) == route)
        }
        for effort in route.efforts {
            #expect(formatDate(effort.at, template: "dMMM") == formatDate(effort.activity.startedAt, template: "dMMM"))
        }
    }

    /// The device's calendar is another value each time it is asked for, but the same calendar.
    @Test func theDevicesCalendarIsEqualToItself() {
        #expect(Calendar.current == Calendar.current)
    }
}
