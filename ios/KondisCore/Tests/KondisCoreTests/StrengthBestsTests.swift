import Foundation
import Testing
@testable import KondisCore

struct StrengthBestsTests {
    private func set(
        _ weightKg: Double?,
        _ reps: Int?,
        kind: String = "working",
        failed: Bool = false
    ) -> ExerciseSessionSet {
        ExerciseSessionSet(
            kind: kind, weightKg: weightKg, reps: reps, durationSeconds: nil, rpe: nil, rir: nil, failed: failed
        )
    }

    @Test func estimatesAreWholeKilosOrPounds() {
        #expect(estimateIn(117.4, "kg") == "117 kg")
        #expect(estimateIn(117.5, "kg") == "118 kg")
        #expect(estimateIn(100 * KG_PER_LB, "lb") == "100 lb")
        #expect(estimateIn(100.0, "lb") == "220 lb")
    }

    @Test func identicalSetsGroupAndWarmupsAreLeftOut() {
        let sets = [
            set(20, 10, kind: "warmup"),
            set(75, 5),
            set(75, 5),
            set(75, 5),
            set(75, 5, failed: true),
            set(70, 8),
        ]
        let groups = strengthSetGroups(sets) { "\(weightText($0.weightKg)) × \($0.reps ?? 0)" }
        #expect(groups == [
            StrengthSetGroup(label: "75 × 5", count: 3, failed: false),
            StrengthSetGroup(label: "75 × 5", count: 1, failed: true),
            StrengthSetGroup(label: "70 × 8", count: 1, failed: false),
        ])
    }

    @Test func heaviestWorkingSetSkipsWarmupsFailuresAndEmptySets() {
        let session = ExerciseSession(
            workoutId: "w",
            workoutName: "Legs",
            activityId: nil,
            startedAt: "2026-03-01T10:00:00Z",
            sets: [set(140, 1, kind: "warmup"), set(130, 0), set(125, 3, failed: true), set(120, 5), set(100, 8)],
            records: []
        )
        #expect(heaviestWorkingKg(session) == 120)
        var none = session
        none.sets = [set(60, 5, kind: "warmup")]
        #expect(heaviestWorkingKg(none) == nil)
    }

    @Test func exerciseDetailDecodesWithDefaults() throws {
        let json = """
        {"exercise":{"id":"e1","name":"Squat","equipment":"barbell","measure":"weight_reps"},
         "sessions":[{"workoutId":"w1","workoutName":"Legs","activityId":null,"startedAt":"2026-03-01T10:00:00Z",
           "sets":[{"kind":"working","weightKg":100,"reps":5}]}],
         "heaviest":{"weightKg":140,"reps":3,"workoutId":"w1","activityId":"a1","achievedAt":"2026-03-01T10:00:00Z"},
         "bestE1rm":null}
        """
        let detail = try KondisJSON.decoder().decode(ExerciseDetail.self, from: Data(json.utf8))
        #expect(detail.exercise.id == "e1")
        #expect(detail.sessions.first?.records == [])
        #expect(detail.sessions.first?.sets.first?.failed == false)
        #expect(detail.heaviest?.activityId == "a1")
        #expect(detail.bestE1rm == nil)
        #expect(detail.e1rmSeries.isEmpty)
        #expect(detail.repMaxes.isEmpty)
    }

    @Test func liftChoicesKeepOnlyRecordedLiftsAndAddTheOneOnShow() {
        let squat = StrengthExercise(id: "squat", name: "Squat", equipment: "barbell", measure: "weight_reps")
        let plank = StrengthExercise(id: "plank", name: "Plank", equipment: "none", measure: "duration")
        let row = StrengthExercise(id: "row", name: "Row", equipment: "cable", measure: "weight_reps")
        let lift = BestLift(value: 100, weightKg: 100, reps: 1, workoutId: "w", achievedAt: "2026-03-01T10:00:00Z")
        let bests = [
            LiftBests(exercise: squat, e1rm: lift, heaviest: lift, lastTrainedAt: nil),
            LiftBests(exercise: plank, e1rm: nil, heaviest: nil, lastTrainedAt: nil),
        ]
        #expect(liftChoices(bests, showing: nil) == [LiftChoice(id: "squat", name: "Squat")])
        let detail = ExerciseDetail(
            exercise: row, sessions: [], e1rmSeries: [], heaviest: nil, bestE1rm: nil, repMaxes: []
        )
        #expect(liftChoices(bests, showing: detail).map(\.id) == ["squat", "row"])
        #expect(liftChoices(nil, showing: detail).map(\.id) == ["row"])
    }

    @Test func addedWeightHasAPlus() {
        #expect(liftWeight(20, added: true, unit: "kg", bodyweight: "Bodyweight") == "+20 kg")
        #expect(liftWeight(100, added: false, unit: "kg", bodyweight: "Bodyweight") == "100 kg")
        // Nothing added reads as bodyweight, not "+0 kg"; a lift that is not bodyweight still reads its weight.
        #expect(liftWeight(0, added: true, unit: "kg", bodyweight: "Bodyweight") == "Bodyweight")
        #expect(liftWeight(0, added: false, unit: "kg", bodyweight: "Bodyweight") == "0 kg")
        let pullUp = StrengthExercise(id: "p", name: "Pull-up", equipment: "none", measure: "bodyweight_reps")
        #expect(isAddedWeight(pullUp))
    }

    @Test func progressPointsAreOldestFirst() {
        let late = ExerciseSession(
            workoutId: "w2", workoutName: "B", activityId: nil, startedAt: "2026-03-08T10:00:00Z",
            sets: [set(110, 5)], records: []
        )
        let early = ExerciseSession(
            workoutId: "w1", workoutName: "A", activityId: nil, startedAt: "2026-03-01T10:00:00Z",
            sets: [set(100, 5)], records: []
        )
        let none = ExerciseSession(
            workoutId: "w0", workoutName: "Z", activityId: nil, startedAt: "2026-02-01T10:00:00Z",
            sets: [set(60, 5, kind: "warmup")], records: []
        )
        let squat = StrengthExercise(id: "squat", name: "Squat", equipment: "barbell", measure: "weight_reps")
        let detail = ExerciseDetail(
            exercise: squat,
            sessions: [late, early, none],
            e1rmSeries: [
                E1rmPoint(workoutId: "w2", activityId: nil, startedAt: "2026-03-08T10:00:00Z", e1rm: 128, weightKg: 110, reps: 5),
                E1rmPoint(workoutId: "w1", activityId: nil, startedAt: "2026-03-01T10:00:00Z", e1rm: 117, weightKg: 100, reps: 5),
            ],
            heaviest: nil, bestE1rm: nil, repMaxes: []
        )
        #expect(strengthProgressPoints(detail, byWeight: true).map(\.value) == [100, 110])
        #expect(strengthProgressPoints(detail, byWeight: false).map(\.value) == [117, 128])
        // Each point keeps its workout, so the chart can follow the past workouts; w0, with only a warm-up, has
        // no point by weight.
        #expect(strengthProgress(detail, byWeight: true).map(\.workoutId) == ["w1", "w2"])
        #expect(strengthProgress(detail, byWeight: false).map(\.workoutId) == ["w1", "w2"])
        #expect(latestE1rm(detail)?.workoutId == "w2")
        #expect(percentOfBest(117, best: 128) == 91)
        #expect(percentOfBest(1, best: 0) == 0)
    }
}

struct ProgressChartMathTests {
    @Test func ticksAreRoundAndSpanTheValues() {
        #expect(niceTicks(1490, 1620) == [1450, 1500, 1550, 1600, 1650])
        #expect(niceTicks(0, 10) == [0, 5, 10])
        #expect(niceTicks(100, 100) == [100, 105])
        let small = niceTicks(0.12, 0.43)
        #expect(small.count == 4)
        #expect(zip(small, [0, 0.2, 0.4, 0.6]).allSatisfy { abs($0 - $1) < 1e-9 })
    }

    @Test func durationTicksStepByMinutes() {
        // A 5K between 24:50 and 27:00 reads 24:00, 25:00, 26:00, 27:00.
        #expect(niceTicks(1490, 1620, steps: ProgressChartMath.durationSteps) == [1440, 1500, 1560, 1620])
        // Twenty minutes of spread steps by ten minutes.
        #expect(niceTicks(1200, 2400, steps: ProgressChartMath.durationSteps) == [1200, 1800, 2400])
    }

    @Test func trendIsAGaussianAverage() {
        let flat = smoothTrend([5, 5, 5, 5, 5])
        #expect(flat.allSatisfy { abs($0 - 5) < 1e-9 })
        let spike = smoothTrend([0, 0, 10, 0, 0])
        #expect(spike[2] < 10 && spike[2] > spike[1] && spike[1] > spike[0])
        #expect(abs(spike[1] - spike[3]) < 1e-9)
        let points = (0 ..< 4).map { ProgressPoint(at: Date(timeIntervalSince1970: Double($0)), value: 1) }
        #expect(ProgressChartMath.trend(points) == nil)
        #expect(ProgressChartMath.trend(points + [points[0]])?.count == 5)
    }

    /// Neighbours too far off to count are left out, which must not move the trend at all.
    @Test func trendIsTheAverageOverEveryValue() {
        func average(_ values: [Double], spread: Double) -> [Double] {
            values.indices.map { index in
                var weights = 0.0
                var sum = 0.0
                for (other, value) in values.enumerated() {
                    let distance = Double(other - index) / spread
                    let weight = exp(-distance * distance / 2)
                    weights += weight
                    sum += weight * value
                }
                return sum / weights
            }
        }
        // 62 is the first distance with no weight at all at the chart's spread.
        for count in [0, 1, 2, 5, 61, 62, 63, 64, 125, 126, 400] {
            for spread in [ProgressChartMath.trendSpread, 0.3, 20] {
                let mixed = (0 ..< count).map { Double($0 * 7919 % 1009) / 7 + 1 }
                // One value and then nothing shows how far off it still counts.
                let first = (0 ..< count).map { $0 == 0 ? 1.0 : 0 }
                for values in [mixed, first] {
                    let expected = average(values, spread: spread)
                    #expect(smoothTrend(values, spread: spread).map(\.bitPattern) == expected.map(\.bitPattern))
                }
            }
        }
    }

    @Test func columnsFillTheWidthOrScroll() {
        #expect(ProgressChartMath.columnWidth(count: 4, viewport: 300) == 75)
        #expect(ProgressChartMath.columnWidth(count: 40, viewport: 300) == 30)
        #expect(ProgressChartMath.columnX(2, column: 30) == 75)
        #expect(ProgressChartMath.columnIndex(atX: 89, column: 30, count: 40) == 2)
        #expect(ProgressChartMath.columnIndex(atX: -5, column: 30, count: 40) == 0)
        #expect(ProgressChartMath.columnIndex(atX: 5000, column: 30, count: 40) == 39)
        #expect(ProgressChartMath.visibleRange(offset: 0, viewport: 300, column: 30, count: 40) == 0 ... 9)
        #expect(ProgressChartMath.visibleRange(offset: 45, viewport: 300, column: 30, count: 40) == 1 ... 11)
        #expect(ProgressChartMath.visibleRange(offset: 900, viewport: 300, column: 30, count: 40) == 30 ... 39)
    }

    @Test func drawsOnlyTheColumnsAroundTheView() {
        func drawn(_ offset: Double, viewport: Double = 300, count: Int = 400) -> ClosedRange<Int> {
            let column = ProgressChartMath.columnWidth(count: count, viewport: viewport)
            return ProgressChartMath.drawnRange(offset: offset, viewport: viewport, column: column, count: count)
        }
        #expect(drawn(0) == 0 ... 11)
        #expect(drawn(45) == 0 ... 13)
        #expect(drawn(6000) == 198 ... 211)
        #expect(drawn(11700) == 388 ... 399)
        // Pulled past its end.
        #expect(drawn(11800) == 391 ... 399)
        #expect(drawn(0, count: 3) == 0 ... 2)
        #expect(ProgressChartMath.drawnRange(offset: 0, viewport: 0, column: 30, count: 1) == 0 ... 0)
        // The canvas reaches a column past the view, and the trend to its edges: the curve starts at the first
        // column's left edge and ends at the last one's.
        for offset in stride(from: 0.0, through: 11700, by: 7) {
            let range = drawn(offset)
            #expect(range.lowerBound == 0 || Double(range.lowerBound) * 30 <= offset - 30)
            #expect(range.upperBound == 399 || Double(range.upperBound) * 30 >= offset + 330)
        }
    }

    @Test func betterIsAlwaysUp() {
        let ticks = [1440.0, 1500, 1560, 1620]
        let top = ProgressChartMath.plotInset
        let bottom = ProgressChartMath.plotHeight - ProgressChartMath.plotInset
        #expect(ProgressChartMath.y(1440, ticks: ticks, higherIsBetter: false) == top)
        #expect(ProgressChartMath.y(1620, ticks: ticks, higherIsBetter: false) == bottom)
        #expect(ProgressChartMath.y(1620, ticks: ticks, higherIsBetter: true) == top)
    }

    @Test func dotsFollowTheMedals() {
        let at = Date(timeIntervalSince1970: 0)
        let points = [
            ProgressPoint(at: at, value: 1500, rank: 2, yearRank: 1),
            ProgressPoint(at: at, value: 1490, rank: 1, yearRank: 1),
            ProgressPoint(at: at, value: 1600, rank: nil, yearRank: 3),
            ProgressPoint(at: at, value: 1700),
        ]
        let best = ProgressChartMath.bestIndex(points, higherIsBetter: false)
        #expect(best == 1)
        #expect(ProgressChartMath.bestIndex(points, higherIsBetter: true) == 3)
        #expect(ProgressChartMath.dot(0, points: points, best: best) == .podium(rank: 2))
        #expect(ProgressChartMath.dot(1, points: points, best: best) == .best)
        #expect(ProgressChartMath.dot(2, points: points, best: best) == .yearMedal(rank: 3))
        #expect(ProgressChartMath.dot(3, points: points, best: best) == .plain)
    }

    @Test func pointsComeFromTheHistoryOldestFirst() {
        func effort(_ id: String, _ startedAt: String, overall: Int, year: Int) -> BestEffortHistoryEffort {
            BestEffortHistoryEffort(
                activityId: id, activityName: nil, sport: "run", startedAt: startedAt, elapsedTime: 1500,
                value: 1500, overallRank: overall, year: 2026, yearRank: year
            )
        }
        let points = ProgressChartMath.points([
            effort("b", "2026-05-01T00:00:00Z", overall: 1, year: 1),
            effort("a", "2026-01-01T00:00:00Z", overall: 7, year: 4),
            effort("x", "not a date", overall: 2, year: 2),
        ])
        #expect(points.count == 2)
        #expect(points[0].rank == nil && points[0].yearRank == nil)
        #expect(points[1].rank == 1 && points[1].yearRank == 1)
    }

    @Test func yearLabelsPinAndSkip() {
        let years = [2024, 2024, 2024, 2025, 2026, 2026, 2026, 2026]
        let width: (Int) -> Double = { _ in 28 }
        func labels(_ offset: Double, viewport: Double = 300) -> [ProgressYearLabel] {
            ProgressChartMath.yearLabels(years: years, offset: offset, viewport: viewport, column: 30, width: width)
        }
        // At the start: 2024 sits past the first column's middle. 2025 has one column, too narrow for its label
        // before 2026's, so it gives way to 2026.
        #expect(labels(0) == [
            ProgressYearLabel(year: 2024, x: 19),
            ProgressYearLabel(year: 2026, x: 139),
        ])
        // Scrolled a little: 2024 stays pinned at the left edge.
        #expect(labels(40).first == ProgressYearLabel(year: 2024, x: 44))
        // Scrolled further: 2025's mark pushes 2024 left, still whole while it is 4 points clear of the edge.
        #expect(labels(65).first == ProgressYearLabel(year: 2024, x: 105 - 28 - 8))
        #expect(ProgressChartMath.startsYear(0, years: years))
        #expect(ProgressChartMath.startsYear(3, years: years))
        #expect(!ProgressChartMath.startsYear(2, years: years))
    }

    @Test func theOutgoingYearFadesInsteadOfBeingCut() {
        let years = [2024, 2024, 2024, 2025, 2026, 2026, 2026, 2026]
        let width: (Int) -> Double = { _ in 28 }
        func labels(_ offset: Double) -> [ProgressYearLabel] {
            ProgressChartMath.yearLabels(years: years, offset: offset, viewport: 300, column: 30, width: width)
        }
        // 2024 is pushed to x 69: 3 points from the edge at 66 it is three quarters faded in.
        #expect(labels(66).first == ProgressYearLabel(year: 2024, x: 69, opacity: 0.75))
        // At the edge it is gone rather than cut, and 2026 is the first label: 2025 gives way to it.
        #expect(labels(70).first == ProgressYearLabel(year: 2026, x: 139))
        // Into 2026: it is pinned on its own, whole.
        #expect(labels(160) == [ProgressYearLabel(year: 2026, x: 164)])
    }

    @Test func aYearLabelStaysBesideItsMarkUntilTheMarkLeaves() {
        let years = [2024, 2024, 2024, 2025, 2025, 2025, 2026, 2026]
        let width: (Int) -> Double = { _ in 28 }
        func label2025(_ offset: Double) -> ProgressYearLabel? {
            ProgressChartMath.yearLabels(years: years, offset: offset, viewport: 300, column: 30, width: width)
                .first { $0.year == 2025 }
        }
        // 2025's mark is at 105. Scrolled to 95 the mark is still in view, so the label sits beside it.
        #expect(label2025(95) == ProgressYearLabel(year: 2025, x: 109))
        // Once the mark leaves, the label is pinned at the edge.
        #expect(label2025(110) == ProgressYearLabel(year: 2025, x: 114))
        // It gets there without a jump: it never moves further than the chart scrolls.
        for step in 0 ..< 160 {
            let offset = 70 + Double(step) * 0.5
            guard let before = label2025(offset), let after = label2025(offset + 0.5) else {
                Issue.record("2025 has no label at offset \(offset)")
                continue
            }
            #expect(abs(after.x - before.x) <= 0.5, "2025 jumped at offset \(offset)")
            #expect(after.opacity == 1)
        }
    }

    @Test func aShortYearNeverSwapsLabelsWithTheNext() {
        // 2023 has one column, so its label cannot fit before 2024's. Scrolling must not swap the two: 2023 is
        // never labelled, and 2024 always is while its mark is in view.
        let years = [2021, 2021, 2021, 2023] + Array(repeating: 2024, count: 8)
        let width: (Int) -> Double = { _ in 28 }
        #expect(ProgressChartMath.labelledYears(years: years, column: 30, width: width) == [0, 4])
        for step in 0 ... 400 {
            let offset = Double(step) * 0.5
            let labels = ProgressChartMath.yearLabels(
                years: years, offset: offset, viewport: 120, column: 30, width: width
            )
            #expect(!labels.contains { $0.year == 2023 }, "2023 labelled at offset \(offset)")
            let mark2024 = ProgressChartMath.columnX(4, column: 30)
            if mark2024 >= offset, mark2024 <= offset + 120 {
                #expect(labels.contains { $0.year == 2024 }, "2024 unlabelled at offset \(offset)")
            }
        }
    }

    @Test func aYearNearTheRightEdgeMovesInToFit() {
        // Ten columns of 30 in a 300 wide view; 2026 starts in the last column, whose middle is at 285.
        let years = Array(repeating: 2025, count: 9) + [2026]
        let width: (Int) -> Double = { _ in 28 }
        let labels = ProgressChartMath.yearLabels(years: years, offset: 0, viewport: 300, column: 30, width: width)
        #expect(labels == [
            ProgressYearLabel(year: 2025, x: 19),
            ProgressYearLabel(year: 2026, x: 300 - 28 - 4),
        ])
        // A year mark past the right edge is not labelled.
        let narrow = ProgressChartMath.yearLabels(years: years, offset: 0, viewport: 270, column: 30, width: width)
        #expect(narrow == [ProgressYearLabel(year: 2025, x: 19)])
    }

    @Test func theChartsPositionCountsEffortsToItsRightEdge() {
        // 40 columns of 30 in a 300 wide view: at the start column 9's right edge is at the view's.
        #expect(ProgressChartMath.position(offset: 0, viewport: 300, column: 30) == 9)
        // A third of a column further on.
        let third = ProgressChartMath.position(offset: 10, viewport: 300, column: 30) ?? .nan
        #expect(abs(third - (9 + 1.0 / 3)) < 1e-9)
        #expect(ProgressChartMath.position(offset: 0, viewport: 0, column: 30) == nil)
        // Scrolling to a position is the way back, kept within the plot's ends.
        #expect(abs(ProgressChartMath.offset(position: third, viewport: 300, column: 30, count: 40) - 10) < 1e-9)
        #expect(ProgressChartMath.offset(position: 2, viewport: 300, column: 30, count: 40) == 0)
        #expect(ProgressChartMath.offset(position: 45, viewport: 300, column: 30, count: 40) == 900)
        // Few efforts fill the width and cannot scroll.
        #expect(ProgressChartMath.offset(position: 1, viewport: 300, column: 75, count: 4) == 0)
    }

    @Test func newestInViewCountsAColumnOnceItsCentreShows() {
        // Column 10's centre shows once the position passes 9.5.
        #expect(ProgressChartMath.newestInView(position: 9, count: 40) == 9)
        #expect(ProgressChartMath.newestInView(position: 9.49, count: 40) == 9)
        #expect(ProgressChartMath.newestInView(position: 9.5, count: 40) == 10)
        #expect(ProgressChartMath.newestInView(position: 39, count: 40) == 39)
        #expect(ProgressChartMath.newestInView(position: -1, count: 40) == 0)
    }

    @Test func chartedEffortsMatchTheChartColumns() {
        func effort(_ id: String, _ startedAt: String) -> BestEffortHistoryEffort {
            BestEffortHistoryEffort(
                activityId: id, activityName: nil, sport: "run", startedAt: startedAt, elapsedTime: 1500,
                value: 1500, overallRank: 9, year: 2026, yearRank: 9
            )
        }
        let efforts = [
            effort("c", "2026-06-01T00:00:00Z"), effort("x", "not a date"), effort("a", "2026-01-01T00:00:00Z"),
        ]
        #expect(ProgressChartMath.charted(efforts).map(\.activityId) == ["a", "c"])
        #expect(ProgressChartMath.points(efforts).count == 2)
    }
}

struct HistorySyncTests {
    @Test func theLowestRowIsTheLastWhoseTopIsOnScreen() {
        let rows = [
            "a": HistoryRowSpan(minY: 280, maxY: 340),
            "b": HistoryRowSpan(minY: 340, maxY: 400),
            "c": HistoryRowSpan(minY: 400, maxY: 460),
        ]
        // The screen ends at 420: c's top is on it, so the list has reached c.
        #expect(HistorySync.lowestRow(rows, above: 420) == "c")
        // At 400 c's top is just off it.
        #expect(HistorySync.lowestRow(rows, above: 400) == "b")
        // The history is still below the screen.
        #expect(HistorySync.lowestRow(rows, above: 280) == nil)
    }

    /// Rows for efforts 12, 11 and 10, newest first, each 60 high, with a year header's 40 between 11 and 10.
    private let tops: [Int: Double] = [12: 280, 11: 340, 10: 440]

    @Test func theListsPositionMovesSmoothlyFromRowToRow() {
        // Until a row reaches the chart's bottom edge the list is at its first row.
        #expect(HistorySync.position(tops: tops, floor: 200) == 12)
        // Row 12's top at the chart: exactly 12.
        #expect(HistorySync.position(tops: tops, floor: 280) == 12)
        // A quarter of the way to row 11's top, and across the header to row 10.
        #expect(HistorySync.position(tops: tops, floor: 295) == 11.75)
        #expect(HistorySync.position(tops: tops, floor: 390) == 10.5)
        // Past the last row laid out it stays there.
        #expect(HistorySync.position(tops: tops, floor: 600) == 10)
        #expect(HistorySync.position(tops: [:], floor: 0) == nil)
    }

    @Test func theListTargetIsWhereTheChartsPositionFalls() {
        #expect(HistorySync.listTarget(position: 12, tops: tops) == 280)
        #expect(HistorySync.listTarget(position: 10.5, tops: tops) == 390)
        // The newest row has no row above to move toward.
        #expect(HistorySync.listTarget(position: 12.5, tops: tops) == 280)
        // A row that is not laid out cannot be aimed at.
        #expect(HistorySync.listTarget(position: 4.5, tops: tops) == nil)
    }

    @Test func scrollingTheListToTheTargetGivesTheChartsPosition() {
        let floor = 300.0
        for step in 0 ... 40 {
            let position = 10 + Double(step) * 0.05
            guard let target = HistorySync.listTarget(position: position, tops: tops) else {
                Issue.record("no target at \(position)")
                continue
            }
            // Scroll the list by target − floor: every row moves up by as much.
            let scrolled = tops.mapValues { $0 - (target - floor) }
            let back = HistorySync.position(tops: scrolled, floor: floor) ?? .nan
            #expect(abs(back - position) < 1e-9, "position \(position) came back as \(back)")
        }
    }
}
