import Foundation
import Testing
@testable import KondisCore

struct DetailRulesTests {
    @Test func queuedRecordingsAreLocal() {
        #expect(ActivityDetailRules.isQueuedForSync("local-123"))
        #expect(!ActivityDetailRules.isQueuedForSync("a1b2"))
    }

    @Test func cyclingAndRunning() {
        #expect(ActivityDetailRules.isCycling("ride"))
        #expect(ActivityDetailRules.isCycling("e_bike_ride"))
        #expect(ActivityDetailRules.isCycling("ebike"))
        #expect(!ActivityDetailRules.isCycling("trail_run"))
        #expect(ActivityDetailRules.isRun("trail_run"))
        #expect(ActivityDetailRules.bestEffortSport(for: "gravel_ride") == "ride")
        #expect(ActivityDetailRules.bestEffortSport(for: "walk") == "run")
    }

    @Test func routeNeedsTwoPoints() {
        #expect(!ActivityDetailRules.hasRoute(nil))
        #expect(!ActivityDetailRules.hasRoute(Track(coordinates: [[11.9, 57.7]])))
        #expect(ActivityDetailRules.hasRoute(Track(coordinates: [[11.9, 57.7], [11.91, 57.71]])))
    }

    /// The app asks for an activity without what it does not show; an older server, and a copy an earlier
    /// version stored, have all of it.
    @Test func theSmallerAnswerDiffersFromTheWholeOneOnlyInItsTrack() throws {
        func answer(track: String, timed: String) throws -> ActivityDetail {
            try KondisJSON.decoder().decode(ActivityDetail.self, from: Data("""
            {"id":"a1","sport":"run","name":"Run","description":"Along the lake","tags":["commute"],
             "startedAt":"2026-03-31T20:00:00Z","matchedRouteCount":2,"location":{"latitude":59,"longitude":18},
             "track":{"type":"LineString","coordinates":\(track)},"heatmapRoute":\(timed),
             "analysis":{"splits":[{"distance":1000,"elapsedTime":300,"startTime":0,"endTime":300,"avgHr":150,
             "elevationChange":2}],"profile":[{"distance":0,"time":0,"altitude":3,"heartRate":150},
             {"distance":2000,"time":620,"altitude":5,"heartRate":152}],"route":\(timed)}}
            """.utf8))
        }
        var whole = try answer(track: "[[18,59],[18.05,59.05],[18.1,59.1]]", timed: #"[{"time":0,"coordinate":[18,59]}]"#)
        var smaller = try answer(track: "[[18,59],[18.1,59.1]]", timed: "[]")
        #expect(whole.track?.coordinates.count == 3)
        #expect(ActivityDetailRules.hasRoute(smaller.track))
        #expect(ActivitySplits.segments(smaller.analysis, units: .metric).segments.count == 1)
        #expect(ActivitySplits.segments(smaller.analysis, units: .imperial).unit == .mile)
        #expect(ElevationChartData(profile: smaller.analysis?.profile ?? [], units: .metric) != nil)
        whole.track = nil
        smaller.track = nil
        #expect(whole == smaller)
    }

    @Test func anActivityWithoutARouteIsPinnedAtItsLocation() {
        let gym = GeoPoint(latitude: 57.7, longitude: 11.97)
        #expect(ActivityDetailRules.place(track: nil, location: gym) == gym)
        #expect(ActivityDetailRules.place(track: Track(coordinates: [[11.9, 57.7]]), location: gym) == gym)
        // A route draws instead of the pin.
        #expect(ActivityDetailRules.place(track: Track(coordinates: [[11.9, 57.7], [11.91, 57.71]]), location: gym) == nil)
        #expect(ActivityDetailRules.place(track: nil, location: nil) == nil)
        #expect(ActivityDetailRules.place(track: nil, location: GeoPoint(latitude: 91, longitude: 0)) == nil)
    }

    @Test func matchedRoutesNeedAnotherActivity() {
        #expect(!ActivityDetailRules.showsMatchedRoutes(nil))
        #expect(!ActivityDetailRules.showsMatchedRoutes(1))
        #expect(ActivityDetailRules.showsMatchedRoutes(2))
    }

    @Test func imagePaths() {
        let image = ActivityImage(id: "1", thumbnail: "t.jpg", preview: "p.jpg", original: "o.jpg")
        #expect(ActivityDetailRules.displayPath(image) == "p.jpg")
        #expect(ActivityDetailRules.thumbnailPath(image) == "t.jpg")
        #expect(ActivityDetailRules.displayPath(ActivityImage(id: "2", thumbnail: "t.jpg")) == "t.jpg")
    }

    @Test func uploadableImages() {
        #expect(ActivityDetailRules.isUploadableImageExtension("HEIC"))
        #expect(ActivityDetailRules.isUploadableImageExtension("jpeg"))
        #expect(!ActivityDetailRules.isUploadableImageExtension("gif"))
    }

    @Test func togglingTagsKeepsOrder() {
        #expect(ActivityDetailRules.toggled(["race"], "commute") == ["race", "commute"])
        #expect(ActivityDetailRules.toggled(["race", "commute"], "race") == ["commute"])
    }

    @Test func blankTextClearsFields() {
        let update = ActivityDetailRules.update(
            name: "  Evening run ", description: " \n ", sport: "run", excludeFromRankings: true, tags: ["race"]
        )
        #expect(update.name == "Evening run")
        #expect(update.description == nil)
        #expect(update.sport == "run")
        #expect(update.excludeFromRankings == true)
        #expect(update.tags == ["race"])
    }

    @Test func sportChoicesFilterAndSort() {
        let all = ActivityDetailRules.sportChoices(query: "")
        #expect(all.popular == RecordSports.common)
        #expect(!all.more.contains("run"))
        #expect(all.more.first == "alpine_ski")

        let ski = ActivityDetailRules.sportChoices(query: "SKI")
        #expect(ski.popular.isEmpty)
        #expect(ski.more.contains("roller_ski"))
        #expect(ski.more.allSatisfy { sportLabel($0).lowercased().contains("ski") })

        let unknown = ActivityDetailRules.sportChoices(query: "", current: "underwater_hockey")
        #expect(unknown.more.contains("underwater_hockey"))
    }
}

struct DetailBestEffortTests {
    private func effort(_ type: String = "5k", overall: Int = 0, year: Int = 0, inYear: Int = 2026) -> BestEffort {
        BestEffort(
            type: type, value: 1500, distance: 5000, elapsedTime: 1500, startTime: 0, endTime: 1500, avgHr: 150,
            elevationChange: 12, overallRank: overall, year: inYear, yearRank: year
        )
    }

    @Test func labels() {
        #expect(BestEffortText.labelKey("half_marathon") == "effort_half_marathon")
        #expect(BestEffortText.englishLabel("half_marathon") == "Half marathon")
        #expect(BestEffortText.englishLabel("power_1h") == "1 hour power")
        #expect(BestEffortText.englishLabel("mystery") == "mystery")
    }

    @Test func powerDurations() {
        #expect(BestEffortText.powerDuration("power_5s")! == (5, .seconds))
        #expect(BestEffortText.powerDuration("power_20m")! == (20, .minutes))
        #expect(BestEffortText.powerDuration("power_2h")! == (2, .hours))
        #expect(BestEffortText.powerDuration("5k") == nil)
        #expect(BestEffortText.powerDuration("power_xm") == nil)
        #expect(BestEffortText.powerDurationKey(.minutes) == "power_duration_minutes")
    }

    @Test func medalsPreferAllTime() {
        #expect(BestEffortText.achievementRank(effort(overall: 2, year: 1)) == 2)
        #expect(BestEffortText.achievementRank(effort(overall: 7, year: 3)) == 3)
        #expect(BestEffortText.achievementRank(effort(overall: 7, year: 4)) == nil)
    }

    @Test func achievementLines() {
        #expect(BestEffortText.achievementText(effort(overall: 1))! == ("new_best_all_time", []))
        #expect(BestEffortText.achievementText(effort(overall: 3, year: 1))! == ("new_third_best_all_time", []))
        #expect(BestEffortText.achievementText(effort(overall: 9, year: 2))! == ("new_second_best_year", ["2026"]))
        #expect(BestEffortText.achievementText(effort(overall: 9, year: 9)) == nil)
    }

    @Test func rates() {
        #expect(BestEffortText.rate(distance: 5000, elapsedTime: 1500, cycling: false, units: .metric) == "5:00 /km")
        #expect(BestEffortText.rate(distance: 10000, elapsedTime: 1000, cycling: true, units: .metric)
            == formatSpeed(10, units: .metric))
        #expect(BestEffortText.rate(distance: 5000, elapsedTime: 0, cycling: false, units: .metric) == "—")
        #expect(BestEffortText.heartRate(152) == "152 bpm")
        #expect(BestEffortText.heartRate(nil) == "—")
        #expect(BestEffortText.watts(301.8) == "301 W")
    }

    @Test func historyValues() {
        let en = Locale(identifier: "en_US")
        #expect(BestEffortText.value(5000, valueKind: "distance", units: .metric, locale: en) == "5.00 km")
        #expect(BestEffortText.value(812, valueKind: "elevation", units: .metric) == "812 m")
        #expect(BestEffortText.value(250, valueKind: "power", units: .metric) == "250 W")
        #expect(BestEffortText.value(1500, valueKind: "duration", units: .metric) == "25:00")
    }

    private func historyEffort(
        _ id: String,
        value: Double = 1500,
        elapsed: Double = 1500,
        startedAt: String = "2026-01-01T00:00:00Z",
        year: Int = 2026,
        yearRank: Int = 1
    ) -> BestEffortHistoryEffort {
        BestEffortHistoryEffort(
            activityId: id, activityName: nil, sport: "run", startedAt: startedAt, elapsedTime: elapsed,
            value: value, overallRank: 9, year: year, yearRank: yearRank
        )
    }

    private func history(_ sport: String, kind: String, distance: Double?) throws -> BestEffortHistory {
        let distance = distance.map { ",\"distance\":\($0)" } ?? ""
        let json = #"{"sport":"\#(sport)","type":"t","valueKind":"\#(kind)","higherIsBetter":false\#(distance)}"#
        return try KondisJSON.decoder().decode(BestEffortHistory.self, from: Data(json.utf8))
    }

    @Test func secondaryValues() throws {
        let en = Locale(identifier: "en_US")
        let effort = historyEffort("a", value: 1500, elapsed: 1620)
        let run = try history("run", kind: "duration", distance: 5000)
        #expect(BestEffortText.secondary(effort, history: run, units: .metric) == "5:00 /km")
        let ride = try history("ride", kind: "duration", distance: 10000)
        #expect(BestEffortText.secondary(historyEffort("b", value: 1000), history: ride, units: .metric, locale: en)
            == formatSpeed(10, units: .metric, locale: en))
        let climb = try history("ride", kind: "elevation", distance: nil)
        #expect(BestEffortText.secondary(effort, history: climb, units: .metric) == "27:00")
        let power = try history("ride", kind: "power", distance: nil)
        #expect(BestEffortText.secondary(effort, history: power, units: .metric) == nil)
    }

    @Test func yearsAreNewestFirstWithTheirBest() {
        let years = BestEffortText.years([
            historyEffort("old", startedAt: "2025-05-01T00:00:00Z", year: 2025, yearRank: 1),
            historyEffort("early", startedAt: "2026-02-01T00:00:00Z", year: 2026, yearRank: 1),
            historyEffort("late", startedAt: "2026-09-01T00:00:00Z", year: 2026, yearRank: 2),
        ])
        #expect(years.map(\.year) == [2026, 2025])
        #expect(years[0].efforts.map(\.activityId) == ["late", "early"])
        #expect(years[0].best.activityId == "early")
    }

    @Test func aYearsEffortsWithoutADateComeLast() {
        let years = BestEffortText.years([
            historyEffort("undated", startedAt: "", yearRank: 3),
            historyEffort("early", startedAt: "2026-02-01T00:00:00Z", yearRank: 1),
            historyEffort("late", startedAt: "2026-09-01T00:00:00.500Z", yearRank: 4),
            historyEffort("same time as late", startedAt: "2026-09-01T00:00:00.500Z", yearRank: 2),
        ])
        #expect(years.map { $0.efforts.map(\.activityId) } == [["late", "same time as late", "early", "undated"]])
        #expect(years[0].best.activityId == "early")
    }

    @Test func rankTitlesNameThePlace() {
        #expect(BestEffortText.rankTitle(rank: 1, valueKind: "duration", label: "5K", ordinal: "1st") ==
            ("best_effort_pr", ["5K"]))
        #expect(BestEffortText.rankTitle(rank: 2, valueKind: "duration", label: "10K", ordinal: "2nd") ==
            ("ranked_fastest_effort", ["2nd", "10K"]))
        #expect(BestEffortText.rankTitle(rank: 3, valueKind: "distance", label: "Longest ride", ordinal: "3rd") ==
            ("best_effort_ranked", ["Longest ride", "3rd"]))
    }

    @Test func podiumIsSortedByRank() {
        func historyEffort(_ id: String, _ rank: Int) -> BestEffortHistoryEffort {
            BestEffortHistoryEffort(
                activityId: id, activityName: nil, sport: "run", startedAt: "2026-01-01T00:00:00Z", elapsedTime: 1,
                value: 1, overallRank: rank, year: 2026, yearRank: rank
            )
        }
        let podium = BestEffortText.podium([historyEffort("a", 3), historyEffort("b", 5), historyEffort("c", 1)])
        #expect(podium.map(\.activityId) == ["c", "a"])
    }
}

struct DetailSplitsTests {
    private func split(_ distance: Double, _ time: Double, hr: Int? = nil, elevation: Double? = nil) -> ActivitySplit {
        ActivitySplit(distance: distance, elapsedTime: time, startTime: 0, endTime: time, avgHr: hr, elevationChange: elevation)
    }

    @Test func kilometreRowsLabelTheShortLastSplit() {
        let analysis = ActivityAnalysis(
            splits: [split(1000, 300, hr: 140, elevation: 4), split(1000, 310), split(420, 130)],
            profile: []
        )
        let (unit, segments) = ActivitySplits.segments(analysis, units: .metric)
        #expect(unit == .kilometre)
        let rows = ActivitySplits.rows(segments, unit: unit, units: .metric, cycling: false, locale: Locale(identifier: "en_US"))
        #expect(rows.map(\.label) == ["1", "2", "0.42"])
        #expect(rows[0].rate == "5:00 /km")
        #expect(rows[0].heartRate == "140")
        #expect(rows[1].heartRate == "—")
        #expect(rows[0].elevation == "4 m")
        #expect(rows[1].elevation == "—")
    }

    @Test func nearlyWholeLastSplitKeepsItsNumber() {
        let segments = [SplitSegment(number: 1, distance: 1000, elapsedTime: 300), SplitSegment(number: 2, distance: 997, elapsedTime: 300)]
        #expect(ActivitySplits.rows(segments, unit: .kilometre, units: .metric, cycling: false).map(\.label) == ["1", "2"])
    }

    @Test func imperialCutsMilesFromTheProfile() {
        // Steady 4 m/s for 2 miles and a bit, climbing a meter every 100 m.
        let profile = stride(from: 0.0, through: 3400, by: 100).map { distance in
            ProfilePoint(distance: distance, time: distance / 4, altitude: distance / 100, heartRate: 150)
        }
        let analysis = ActivityAnalysis(splits: [split(1000, 250)], profile: profile)
        let (unit, segments) = ActivitySplits.segments(analysis, units: .imperial)
        #expect(unit == .mile)
        #expect(segments.count == 3)
        #expect(abs(segments[0].distance - ActivitySplits.mile) < 0.001)
        #expect(abs(segments[0].elapsedTime - ActivitySplits.mile / 4) < 0.001)
        #expect(abs((segments[0].elevationChange ?? 0) - ActivitySplits.mile / 100) < 0.001)
        #expect(segments[0].avgHr == 150)
        let rows = ActivitySplits.rows(segments, unit: unit, units: .imperial, cycling: false, locale: Locale(identifier: "en_US"))
        #expect(rows.map(\.label) == ["1", "2", String(format: "%.2f", (3400 - 2 * ActivitySplits.mile) / ActivitySplits.mile)])
        #expect(rows[0].rate == formatPace(4, units: .imperial))
    }

    @Test func imperialWithoutProfileKeepsKilometres() {
        let analysis = ActivityAnalysis(splits: [split(1000, 250)], profile: [])
        let (unit, segments) = ActivitySplits.segments(analysis, units: .imperial)
        #expect(unit == .kilometre)
        #expect(segments.count == 1)
        #expect(ActivitySplits.segments(nil, units: .metric).segments.isEmpty)
    }

    @Test func interpolationIgnoresShortProfiles() {
        #expect(ActivitySplits.time(at: 0, in: []) == nil)
        #expect(ActivitySplits.segments(fromProfile: [], length: 1000).isEmpty)
    }
}

struct DetailElevationTests {
    @Test func convertsAndThins() throws {
        let profile = (0 ..< 1000).map { index in
            ProfilePoint(distance: Double(index) * 10, time: Double(index), altitude: 100 + Double(index % 50), heartRate: nil)
        }
        let metric = try #require(ElevationChartData(profile: profile, units: .metric))
        #expect(metric.points.count == ElevationChartData.maxPoints)
        #expect(metric.points.first?.distance == 0)
        #expect(abs((metric.points.last?.distance ?? 0) - 9.99) < 0.0001)
        #expect(metric.distanceUnit == "km")
        #expect(metric.minAltitude >= 100)
        #expect(metric.maxAltitude <= 149)

        let imperial = try #require(ElevationChartData(profile: profile, units: .imperial))
        #expect(imperial.altitudeUnit == "ft")
        #expect(abs(imperial.minAltitude - metric.minAltitude * 3.28084) < 0.001)
    }

    @Test func flatRoutesGetRoom() throws {
        let profile = [
            ProfilePoint(distance: 0, time: 0, altitude: 20, heartRate: nil),
            ProfilePoint(distance: 1000, time: 300, altitude: 20, heartRate: nil),
        ]
        let data = try #require(ElevationChartData(profile: profile, units: .metric))
        #expect(data.altitudeDomain.upperBound - data.altitudeDomain.lowerBound >= 10)
        #expect(ElevationChartData(profile: [profile[0]], units: .metric) == nil)
    }
}

struct DetailRouteTests {
    @Test func pointsSkipInvalidCoordinates() {
        let track = Track(coordinates: [[11.9, 57.7], [11.91], [200, 57.7], [11.92, 57.72, 30]])
        #expect(RouteGeometry.points(track) == [
            GeoPoint(latitude: 57.7, longitude: 11.9), GeoPoint(latitude: 57.72, longitude: 11.92),
        ])
    }

    @Test func regionFitsWithPadding() throws {
        let region = try #require(RouteGeometry.region(fitting: [
            GeoPoint(latitude: 57.7, longitude: 11.9), GeoPoint(latitude: 57.8, longitude: 12.1),
        ]))
        #expect(abs(region.center.latitude - 57.75) < 1e-9)
        #expect(abs(region.center.longitude - 12.0) < 1e-9)
        #expect(abs(region.latitudeDelta - 0.13) < 1e-9)
        #expect(abs(region.longitudeDelta - 0.26) < 1e-9)
    }

    @Test func singlePointGetsAMinimumSpan() throws {
        let region = try #require(RouteGeometry.region(fitting: [GeoPoint(latitude: 1, longitude: 2)]))
        #expect(region.latitudeDelta == 0.004)
        #expect(RouteGeometry.region(fitting: []) == nil)
    }

    @Test func simplifiedKeepsEnds() {
        let points = (0 ..< 5000).map { GeoPoint(latitude: Double($0) / 10000, longitude: 0) }
        let simplified = RouteGeometry.simplified(points, limit: 100)
        #expect(simplified.count == 100)
        #expect(simplified.first == points.first)
        #expect(simplified.last == points.last)
    }
}

struct DetailMatchedRoutesTests {
    private let utc: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()

    private func activity(
        _ id: String,
        _ startedAt: String,
        speed: Double?,
        sport: String = "run",
        movingTime: Double? = nil
    ) -> Activity {
        Activity(
            id: id,
            sport: sport,
            startedAt: startedAt,
            metrics: ActivityMetrics(elapsedTime: 1000, movingTime: movingTime, avgSpeed: speed)
        )
    }

    private func matched(_ source: String, _ activities: [Activity]) -> MatchedRouteEfforts {
        MatchedRouteEfforts(history: MatchedRouteHistory(sourceActivityId: source, activities: activities), calendar: utc)
    }

    @Test func effortsAreOldestFirstAndRankedBySpeed() {
        let route = matched("b", [
            activity("b", "2026-03-02T00:00:00Z", speed: 4),
            activity("a", "2026-03-01T00:00:00Z", speed: 2),
            activity("c", "2026-03-03T00:00:00Z", speed: nil),
            activity("d", "2026-03-04T00:00:00Z", speed: 3),
            activity("e", "not a date", speed: 5),
        ])
        #expect(!route.cycling)
        #expect(route.sourceActivityId == "b")
        // An activity without a start time is left out.
        #expect(route.efforts.map(\.activity.id) == ["a", "b", "c", "d"])
        #expect(route.efforts.map(\.overallRank) == [3, 1, 0, 2])
        // Without a speed there is nothing to chart.
        #expect(route.charted.map(\.activity.id) == ["a", "b", "d"])
        #expect(route.podium.map(\.activity.id) == ["b", "d", "a"])
        #expect(route.sourceIndex == 1)
    }

    @Test func theEarlierOfATieRanksFirst() {
        let route = matched("a", [
            activity("late", "2026-05-01T00:00:00Z", speed: 3),
            activity("early", "2026-04-01T00:00:00Z", speed: 3),
            activity("slow", "2026-03-01T00:00:00Z", speed: 2),
            activity("zero", "2026-02-01T00:00:00Z", speed: 0),
        ])
        #expect(route.podium.map(\.activity.id) == ["early", "late", "slow"])
        #expect(route.efforts.first { $0.activity.id == "zero" }?.speed == nil)
        #expect(route.efforts.first { $0.activity.id == "zero" }?.overallRank == 0)
    }

    @Test func eachYearRanksOnItsOwn() {
        let route = matched("a", [
            activity("a", "2025-06-01T00:00:00Z", speed: 2),
            activity("b", "2025-07-01T00:00:00Z", speed: 3),
            activity("c", "2026-01-01T00:00:00Z", speed: 1),
            activity("d", "2026-02-01T00:00:00Z", speed: nil),
            activity("e", "2026-03-01T00:00:00Z", speed: 1.5),
        ])
        #expect(route.efforts.map(\.yearRank) == [2, 1, 2, 0, 1])
        let years = route.years
        #expect(years.map(\.year) == [2026, 2025])
        #expect(years[0].efforts.map(\.activity.id) == ["e", "d", "c"])
        #expect(years[0].best?.activity.id == "e")
        #expect(years[1].best?.activity.id == "b")
        // The source has a speed, so the chart opens on it; one without has no column.
        #expect(route.sourceIndex == 0)
        #expect(matched("d", route.efforts.map(\.activity)).sourceIndex == nil)
    }

    @Test func aRunAveragesItsPaces() throws {
        let route = matched("a", [
            activity("a", "2026-03-01T00:00:00Z", speed: 2),
            activity("b", "2026-03-02T00:00:00Z", speed: 4),
            activity("c", "2026-03-03T00:00:00Z", speed: nil),
        ])
        // Paces of 500 and 250 s/km average 375 s/km, not the pace of the mean speed (333 s/km).
        let average = try #require(route.averageSpeed)
        #expect(abs(1000 / average - 375) < 1e-9)
        #expect(route.performance(average, units: .metric) == "6:15 /km")
    }

    @Test func aRideAveragesItsSpeeds() throws {
        let route = matched("a", [
            activity("a", "2026-03-01T00:00:00Z", speed: 8, sport: "ride"),
            activity("b", "2026-03-02T00:00:00Z", speed: 10, sport: "gravel_ride"),
        ])
        #expect(route.cycling)
        #expect(try #require(route.averageSpeed) == 9)
        #expect(route.performance(10, units: .metric, locale: Locale(identifier: "en_US")) == "36.0 km/h")
    }

    @Test func theSourceFallsBackToTheFirstActivity() {
        let route = matched("missing", [
            activity("r", "2026-03-01T00:00:00Z", speed: 8, sport: "ride"),
            activity("s", "2026-03-02T00:00:00Z", speed: 3),
        ])
        #expect(route.sourceActivityId == "r")
        #expect(route.cycling)
    }

    @Test func emptyHistory() {
        let route = MatchedRouteEfforts(history: MatchedRouteHistory(sourceActivityId: "x", activities: nil))
        #expect(route.efforts.isEmpty)
        #expect(route.charted.isEmpty)
        #expect(route.podium.isEmpty)
        #expect(route.averageSpeed == nil)
        #expect(route.sourceIndex == nil)
        #expect(!route.cycling)
        #expect(MatchedRouteEfforts(history: nil).efforts.isEmpty)
    }

    @Test func chartValuesAreInDisplayUnits() {
        #expect(MatchedRouteEfforts.chartValue(speed: 4, cycling: false, units: .metric) == 250)
        #expect(abs(MatchedRouteEfforts.chartValue(speed: 4, cycling: false, units: .imperial) - 402.336) < 1e-9)
        #expect(abs(MatchedRouteEfforts.chartValue(speed: 10, cycling: true, units: .metric) - 36) < 1e-9)
        #expect(abs(MatchedRouteEfforts.chartValue(speed: 10, cycling: true, units: .imperial) - 22.36936) < 1e-9)
        for cycling in [false, true] {
            for units in [UnitSystem.metric, .imperial] {
                let value = MatchedRouteEfforts.chartValue(speed: 3.7, cycling: cycling, units: units)
                #expect(abs(MatchedRouteEfforts.speed(chartValue: value, cycling: cycling, units: units) - 3.7) < 1e-9)
            }
        }
        #expect(MatchedRouteEfforts.speed(chartValue: 0, cycling: false, units: .metric) == 0)
    }

    @Test func chartPointsCarryTheirMedals() {
        let route = matched("a", [
            activity("a", "2026-03-01T00:00:00Z", speed: 2),
            activity("b", "2026-03-02T00:00:00Z", speed: 4),
            activity("c", "2026-03-03T00:00:00Z", speed: 1),
            activity("d", "2026-03-04T00:00:00Z", speed: 0.5),
        ])
        let points = route.points(units: .metric)
        #expect(points.map(\.value) == [500, 250, 1000, 2000])
        #expect(points.map(\.rank) == [2, 1, 3, nil])
        #expect(points.map(\.yearRank) == [2, 1, 3, nil])
    }

    @Test func ticksReadAsPacesOrWholeSpeeds() {
        let english = Locale(identifier: "en_US")
        #expect(MatchedRouteEfforts.tickLabel(300, cycling: false) == "5:00")
        #expect(MatchedRouteEfforts.tickLabel(330, cycling: false) == "5:30")
        #expect(MatchedRouteEfforts.tickLabel(25, cycling: true, locale: english) == "25")
        #expect(MatchedRouteEfforts.tickLabel(0.1 * 250, cycling: true, locale: english) == "25")
        #expect(MatchedRouteEfforts.tickLabel(27.5, cycling: true, locale: english) == "27.5")
        #expect(MatchedRouteEfforts.tickLabel(27.5, cycling: true, locale: Locale(identifier: "sv_SE")) == "27,5")
    }

    @Test func movingTimeFallsBackToElapsed() {
        #expect(MatchedRouteEfforts.movingTime(activity("a", "2026-03-01T00:00:00Z", speed: 2, movingTime: 950)) == "15:50")
        #expect(MatchedRouteEfforts.movingTime(activity("a", "2026-03-01T00:00:00Z", speed: 2)) == "16:40")
        #expect(MatchedRouteEfforts.movingTime(Activity(id: "a", sport: "run", startedAt: "2026-03-01T00:00:00Z")) == nil)
    }
}

struct DetailDiscussionTests {
    private let now = KondisDate.parse("2026-12-16T12:00:00Z")!

    @Test func commentAges() {
        #expect(CommentAge("2026-12-16T11:59:30Z", now: now) == .justNow)
        #expect(CommentAge("2026-12-16T11:15:00Z", now: now) == .minutes(45))
        #expect(CommentAge("2026-12-16T09:00:00Z", now: now) == .hours(3))
        #expect(CommentAge("2026-12-14T11:00:00Z", now: now) == .days(2))
        #expect(CommentAge("2026-12-01T12:00:00Z", now: now) == .date(KondisDate.parse("2026-12-01T12:00:00Z")!))
        #expect(CommentAge("2026-12-16T12:05:00Z", now: now) == .justNow)
        #expect(CommentAge("yesterday", now: now) == .unparsed("yesterday"))
    }

    private func comment(_ id: String) -> KondisCore.Comment {
        KondisCore.Comment(
            id: id,
            body: "Nice",
            createdAt: "2026-12-16T11:00:00Z",
            updatedAt: "2026-12-16T11:00:00Z",
            user: SocialUser(id: "u", firstName: "Ada", lastName: "L")
        )
    }

    @Test func pagingSkipsDuplicates() {
        var thread = CommentThread()
        #expect(!thread.loaded)
        thread.reset(with: CommentPage(comments: [comment("1"), comment("2")], nextCursor: "c"))
        #expect(thread.hasMore)
        thread.append(CommentPage(comments: [comment("2"), comment("3")], nextCursor: nil))
        #expect(thread.comments.map(\.id) == ["1", "2", "3"])
        #expect(!thread.hasMore)
    }

    @Test func aThreadLoadedAgainShowsAsMuchAsBefore() {
        func reload(_ thread: CommentThread, from comments: [KondisCore.Comment]) -> CommentThread {
            var fresh = CommentThread()
            repeat {
                let end = min(fresh.comments.count + 2, comments.count)
                let page = Array(comments[fresh.comments.count ..< end])
                fresh.append(CommentPage(comments: page, nextCursor: end < comments.count ? "c" : nil))
            } while thread.needsMore(than: fresh)
            return fresh
        }
        let all = (1 ... 7).map { comment(String($0)) }

        let first = reload(CommentThread(), from: all)
        #expect(first.comments.count == 2)
        var more = first
        more.append(CommentPage(comments: Array(all[2 ..< 4]), nextCursor: "c"))
        #expect(reload(more, from: all).comments == Array(all.prefix(4)))

        // A comment posted at the end shows when the end was in view, also when it takes a page of its own.
        more.append(CommentPage(comments: Array(all[4 ..< 6]), nextCursor: nil))
        #expect(reload(more, from: all).comments == all)
        // One was deleted.
        #expect(reload(more, from: Array(all.prefix(5))).comments == Array(all.prefix(5)))
    }

    @Test func postedCommentWaitsForLaterPages() {
        var thread = CommentThread()
        thread.reset(with: CommentPage(comments: [comment("1")], nextCursor: "c"))
        thread.add(comment("9"))
        #expect(thread.comments.map(\.id) == ["1"])
        thread.append(CommentPage(comments: [comment("2")], nextCursor: nil))
        thread.add(comment("9"))
        thread.add(comment("9"))
        #expect(thread.comments.map(\.id) == ["1", "2", "9"])
    }
}
