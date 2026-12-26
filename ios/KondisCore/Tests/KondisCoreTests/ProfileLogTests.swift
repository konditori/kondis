import Foundation
import Testing
@testable import KondisCore

/// Ported from the Android client's ui/profile/ProfileLogTest.kt, with the page logic the iOS screen moved here.
struct ProfileLogTests {
    private let stockholm = TimeZone(identifier: "Europe/Stockholm")!
    private let utc = TimeZone(identifier: "UTC")!
    private let us = Locale(identifier: "en_US")

    /// Fills placeholders like the app's tr, from a tiny English catalog.
    private let translate: ProfileTranslate = { key, arguments in
        let strings = [
            "profile_lifts_one": "1 lift", "profile_lifts": "{count} lifts",
            "profile_sets_one": "1 set", "profile_sets": "{count} sets",
            "profile_activities_one": "1 activity", "profile_activities": "{count} activities",
            "strength_volume": "Volume",
        ]
        return Translations.format(strings[key] ?? key, arguments)
    }

    private func activity(_ id: String, _ startedAt: String, offsetMinutes: Int? = 60) -> Activity {
        Activity(
            id: id,
            sport: "run",
            startedAt: startedAt,
            timezoneOffsetMinutes: offsetMinutes,
            createdAt: startedAt,
            updatedAt: startedAt
        )
    }

    @Test func anActivitysMonthIsTheMonthOfItsOwnLocalStart() throws {
        // 22:30 on 31 March in New York is already 1 April in UTC and in Stockholm.
        let run = activity("a", "2026-04-01T02:30:00Z", offsetMinutes: -240)

        let start = try #require(run.localStart(fallbackZone: stockholm))
        let fields: [Int] = [start.year, start.month, start.day]
        #expect(fields == [2026, 3, 31])
        #expect(groupByLocalMonth([run], fallbackZone: stockholm).map(\.month) == [YearMonth(year: 2026, month: 3)])
    }

    @Test func anActivitySavedWithoutAnOffsetFallsBackToTheDeviceTimeZone() {
        let ride = activity("a", "2026-03-31T22:30:00Z", offsetMinutes: nil)

        #expect(groupByLocalMonth([ride], fallbackZone: stockholm).map(\.month) == [YearMonth(year: 2026, month: 4)])
        #expect(groupByLocalMonth([ride], fallbackZone: utc).map(\.month) == [YearMonth(year: 2026, month: 3)])
    }

    @Test func monthsKeepTheNewestFirstOrderAndEachKeepsItsActivitiesInOrder() {
        let activities = [
            activity("dec-2", "2026-12-14T07:00:00Z"),
            activity("dec-1", "2026-12-01T07:00:00Z"),
            activity("nov-1", "2026-11-30T07:00:00Z"),
            activity("oct-1", "2026-10-02T07:00:00Z"),
        ]

        let months = groupByLocalMonth(activities, fallbackZone: stockholm)

        #expect(months.map(\.month) == [
            YearMonth(year: 2026, month: 12), YearMonth(year: 2026, month: 11), YearMonth(year: 2026, month: 10),
        ])
        #expect(months[0].activities.map(\.id) == ["dec-2", "dec-1"])
    }

    @Test func anUnreadableStartIsLeftOutRatherThanBreakingTheLog() {
        let months = groupByLocalMonth([activity("bad", "yesterday"), activity("ok", "2026-12-01T07:00:00Z")])

        #expect(months.flatMap { $0.activities.map(\.id) } == ["ok"])
    }

    @Test func totalsAddUpEverySportOfAMonth() {
        let totals = ActivityTotals(months: [
            ActivityMonthTotal(month: "2026-12", sport: "run", count: 3, distance: 21000, movingTime: 6300, volumeKg: 0),
            ActivityMonthTotal(
                month: "2026-12",
                sport: "weight_training",
                count: 2,
                distance: 0,
                movingTime: 7200,
                volumeKg: 8400
            ),
            ActivityMonthTotal(month: "2026-11", sport: "ride", count: 1, distance: 40000, movingTime: 5400, volumeKg: 0),
            ActivityMonthTotal(month: "garbage", sport: "run", count: 9, distance: 0, movingTime: 0, volumeKg: 0),
        ]).byMonth()

        #expect(totals.count == 2)
        #expect(totals[YearMonth(year: 2026, month: 12)] ==
            MonthTotals(count: 5, distance: 21000, movingTime: 13500, volumeKg: 8400))
        #expect(totals[YearMonth(year: 2026, month: 11)] ==
            MonthTotals(count: 1, distance: 40000, movingTime: 5400, volumeKg: 0))
    }

    @Test func monthTotalsReadAsHoursAndMinutes() {
        #expect(formatHoursMinutes(9 * 3600 + 40 * 60) == "9 h 40 min")
        #expect(formatHoursMinutes(35 * 60 + 10) == "35 min")
        #expect(formatHoursMinutes(0) == "0 min")
    }

    @Test func volumeIsWholeKilosOrPoundsWithGrouping() {
        #expect(formatVolume(8437.5, unit: "kg", locale: us) == "8,438 kg")
        #expect(formatVolume(453.59237, unit: "lb", locale: us) == "1,000 lb")
    }

    @Test func aMonthHeaderNamesTheMonthAndYear() {
        #expect(formatMonth(YearMonth(year: 2026, month: 12), locale: us) == "December 2026")
        #expect(formatMonth(YearMonth(year: 2026, month: 12), locale: Locale(identifier: "sv")) == "December 2026")
    }

    // MARK: Beyond the Android test: the page logic the screen calls.

    @Test func theMonthLineAddsOnlyTheTotalsThereAre() {
        let line = monthTotalsLine(
            MonthTotals(count: 5, distance: 21000, movingTime: 13500, volumeKg: 8400),
            units: .metric, locale: us, translate: translate
        )
        #expect(line == "5 activities · 21.0 km · 3 h 45 min · Volume 8,400 kg")
        #expect(monthTotalsLine(
            MonthTotals(count: 1, distance: 0, movingTime: 0, volumeKg: 0),
            units: .metric,
            locale: us,
            translate: translate
        ) == "1 activity")
    }

    @Test func aRunShowsDistanceTimeAndPace() {
        var run = activity("r", "2026-12-01T07:00:00Z")
        run.metrics = ActivityMetrics(elapsedTime: 1600, movingTime: 1500, distance: 5000, avgSpeed: 5000.0 / 1500)
        #expect(logColumns(run, units: .metric, locale: us, translate: translate) == ["5.00 km", "25:00", "5:00 /km"])
    }

    @Test func aRideShowsSpeedAndAnActivityWithoutDistanceLeavesItsColumnsBlank() {
        var ride = activity("r", "2026-12-01T07:00:00Z")
        ride.sport = "ride"
        ride.metrics = ActivityMetrics(elapsedTime: 3600, distance: 30000, avgSpeed: 30000.0 / 3600)
        #expect(logColumns(ride, units: .metric, locale: us, translate: translate) == ["30.0 km", "1:00:00", "30.0 km/h"])

        var yoga = activity("y", "2026-12-01T07:00:00Z")
        yoga.sport = "yoga"
        yoga.metrics = ActivityMetrics(elapsedTime: 1800)
        #expect(logColumns(yoga, units: .metric, locale: us, translate: translate) == ["", "30:00", ""])
    }

    @Test func aWorkoutShowsLiftsSetsAndVolumeInItsOwnUnit() {
        var workout = activity("w", "2026-12-01T07:00:00Z")
        workout.sport = "weight_training"
        workout.strength = StrengthSummary(
            durationSeconds: 3600,
            workingSets: 1,
            reps: 5,
            volumeKg: 453.59237,
            recordCount: 0,
            weightUnit: "lb",
            exerciseCount: 3
        )
        #expect(logColumns(workout, units: .metric, locale: us, translate: translate) == ["3 lifts", "1 set", "1,000 lb"])
    }

    @Test func theDayColumnNamesTheLocalWeekday() throws {
        let start = try #require(activity("a", "2026-12-15T10:00:00Z").localStart(fallbackZone: utc))
        #expect(formatWeekdayShort(start, locale: us) == "Tue")
    }

    @Test func theLogOnlyOpensToTheOwnerAndToFollowers() {
        let person = PersonSearchResult(user: SocialUser(id: "p", firstName: "Ada", lastName: "L"), relation: SocialRelation())
        #expect(person.canView(own: true))
        #expect(!person.canView(own: false))

        var following = person
        following.relation.following = true
        #expect(following.canView(own: false))
        following.relation.blockedViewer = true
        #expect(!following.canView(own: false))
    }

    @Test func theFollowButtonUndoesWhatIsThere() {
        #expect(FollowAction(SocialRelation()) == .follow)
        #expect(FollowAction(SocialRelation(outgoingRequest: true)) == .cancelRequest)
        #expect(FollowAction(SocialRelation(following: true, outgoingRequest: true)) == .unfollow)
    }

    @Test func aNextPageAddsOnlyActivitiesNotShownYet() {
        let first = [activity("a", "2026-12-02T07:00:00Z"), activity("b", "2026-12-01T07:00:00Z")]
        let next = [activity("b", "2026-12-01T07:00:00Z"), activity("c", "2026-11-30T07:00:00Z")]
        #expect(appendingNewActivities(first, next).map(\.id) == ["a", "b", "c"])
    }

    @Test func aFailedPageWaitsForATap() {
        #expect(shouldLoadMore(nextCursor: "x", loading: false, loadingMore: false, loadMoreFailed: false))
        #expect(!shouldLoadMore(nextCursor: "x", loading: false, loadingMore: false, loadMoreFailed: true))
        #expect(!shouldLoadMore(nextCursor: nil, loading: false, loadingMore: false, loadMoreFailed: false))
    }
}
