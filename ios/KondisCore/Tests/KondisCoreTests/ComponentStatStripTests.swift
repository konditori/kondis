import Foundation
import Testing
@testable import KondisCore

/// Ported from the Android client's StatStripTest.
struct ComponentStatStripTests {
    private func parts(_ value: String) -> [String?] {
        let split = splitUnit(value)
        return [split.number, split.unit]
    }

    @Test func unitsSplitOffFormattedValues() {
        #expect(parts("6.80 km") == ["6.80", "km"])
        #expect(parts("5:02 /km") == ["5:02", "/km"])
        #expect(parts("11.9 km/h") == ["11.9", "km/h"])
    }

    @Test func valuesWithoutAUnitStayWhole() {
        #expect(parts("1:14:40") == ["1:14:40", nil])
        #expect(parts("—") == ["—", nil])
        #expect(parts("1 234") == ["1 234", nil])
        #expect(parts(" km") == [" km", nil])
        #expect(parts("6.80 ") == ["6.80 ", nil])
    }
}

struct ComponentAchievementTests {
    private func effort(_ type: String, overall: Int, year: Int) -> BestEffortSummary {
        BestEffortSummary(type: type, value: 1, overallRank: overall, yearRank: year)
    }

    @Test func rankPrefersAllTimeTopThree() {
        #expect(achievementRank(effort("5k", overall: 2, year: 1)) == 2)
        #expect(achievementRank(effort("5k", overall: 7, year: 1)) == 1)
    }

    @Test func badgesAreDistinctBestFirstAndAtMostThree() {
        let efforts = [
            effort("10k", overall: 9, year: 3),
            effort("5k", overall: 1, year: 1),
            effort("1k", overall: 5, year: 1),
            effort("1_mile", overall: 2, year: 2),
            effort("marathon", overall: 9, year: 4),
        ]
        #expect(distinctAchievementEfforts(efforts).map(\.type) == ["5k", "1_mile", "10k"])
    }

    @Test func countShowsOnlyWhenBadgesDoNotSayItAll() {
        let gold = effort("5k", overall: 1, year: 1)
        let silver = effort("1k", overall: 9, year: 2)
        let bronze = effort("10k", overall: 9, year: 3)
        #expect(!shouldShowAchievementCount(1, [gold]))
        #expect(!shouldShowAchievementCount(2, [silver, bronze]))
        #expect(shouldShowAchievementCount(2, [gold, silver]))
        #expect(!shouldShowAchievementCount(3, [gold, silver, bronze]))
        #expect(shouldShowAchievementCount(4, [gold, silver, bronze]))
    }

    @Test func personalRecordPrefersPowerThenLongerEfforts() {
        var activity = Activity(id: "a", sport: "ride", startedAt: "2026-01-01T00:00:00Z")
        activity.topBestEfforts = [
            effort("longest_ride", overall: 1, year: 1),
            effort("power_5s", overall: 2, year: 1),
            effort("power_20m", overall: 3, year: 1),
        ]
        #expect(activity.personalRecord()?.type == "power_20m")

        activity.topBestEfforts = [
            effort("5k", overall: 2, year: 1),
            effort("10k", overall: 3, year: 1),
            effort("marathon", overall: 4, year: 1),
        ]
        #expect(activity.personalRecord()?.type == "10k")

        activity.topBestEfforts = [
            effort("marathon", overall: 2, year: 1),
            effort("100k", overall: 1, year: 1),
        ]
        #expect(activity.personalRecord()?.type == "100k")

        activity.topBestEfforts = [effort("5k", overall: 5, year: 1)]
        #expect(activity.personalRecord() == nil)
    }

    @Test func achievementTexts() {
        #expect(achievementText(effort("5k", overall: 1, year: 1)) == "Your fastest 5K!")
        #expect(achievementText(effort("half_marathon", overall: 2, year: 1)) == "Your 2nd fastest Half marathon!")
        #expect(achievementText(effort("elevation_gain", overall: 3, year: 1)) == "Your 3rd best Elevation gain!")
        #expect(achievementText(effort("longest_ride", overall: 2, year: 1)) == "Your 2nd longest ride!")
        #expect(achievementText(effort("biggest_climb", overall: 1, year: 1)) == "Your biggest climb!")
        #expect(
            achievementText(effort("power_1m", overall: 1, year: 1))
                == "Your highest power output for 1 minute ever!"
        )
        #expect(
            achievementText(effort("power_20m", overall: 3, year: 1))
                == "Your 3rd highest power output for 20 minutes ever!"
        )
    }

    @Test func powerDurations() {
        #expect(powerDuration("power_5s") == 5)
        #expect(powerDuration("power_8m") == 480)
        #expect(powerDuration("power_2h") == 7200)
        #expect(powerDuration("5k") == 0)
        #expect(powerDuration("power_xm") == 0)
        #expect(bestEffortLabel("50_miles") == "50 miles")
        #expect(bestEffortLabel("unknown") == "unknown")
        #expect(rankDescription(1) == "personal record for the year")
        #expect(rankDescription(2) == "number 2 for the year")
    }
}
