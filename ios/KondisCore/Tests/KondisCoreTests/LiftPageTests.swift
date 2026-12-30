import Foundation
import Testing
@testable import KondisCore

/// What the strength tab keeps from a load must be what it worked out on every redraw before.
struct LiftPageTests {
    /// Starts as the server writes them and as it should not: without a fraction, with an offset, several at the same
    /// moment, and no date at all.
    private static func start(_ index: Int) -> String {
        let written = KondisDate.string(from: Date(timeIntervalSince1970: Double.random(in: 0 ..< 1_800_000_000)))
        return switch index % 10 {
        case 0: KondisDate.wholeSecondString(from: Date(timeIntervalSince1970: Double(index) * 86400))
        case 1: written.replacingOccurrences(of: "Z", with: "+05:30")
        case 2: ["", "yesterday", "2026-02-30T07:00:00.000Z", "2026-13-01T00:00:00Z", "2026-01-01"][index / 10 % 5]
        // The latest of all, more than once.
        case 3, 4: "2027-06-01T00:00:00.000Z"
        default: written
        }
    }

    private static func detail(count: Int) -> ExerciseDetail {
        var detail = ExerciseDetail(
            exercise: StrengthExercise(id: "squat", name: "Squat", equipment: "barbell", measure: "weight_reps"),
            sessions: [], e1rmSeries: [], heaviest: nil, bestE1rm: nil, repMaxes: []
        )
        for index in 0 ..< count {
            let start = start(index)
            let weight = Double(index % 9) * 10
            detail.sessions.append(ExerciseSession(
                workoutId: "w\(index)", workoutName: "Lower", activityId: nil, startedAt: start,
                sets: [ExerciseSessionSet(
                    kind: index % 7 == 0 ? "warmup" : "working", weightKg: weight, reps: 5, durationSeconds: nil,
                    rpe: nil, rir: nil, failed: false
                )],
                records: []
            ))
            // Some workouts have no estimate, and now and then the two say another start.
            if index % 6 == 5 { continue }
            detail.e1rmSeries.append(E1rmPoint(
                workoutId: "w\(index)", activityId: nil, startedAt: index % 11 == 0 ? Self.start(index + 5) : start,
                e1rm: weight + 20, weightKg: weight, reps: 5
            ))
        }
        return detail
    }

    @Test(arguments: [0, 1, 3, 4, 300]) func aPageShowsWhatTheLiftSays(count: Int) {
        for _ in 0 ..< 5 {
            let detail = Self.detail(count: count)
            let page = LiftPage(detail)
            #expect(page.detail == detail)
            #expect(page.latestE1rm == latestOnMain(detail))
            #expect(page.progress(byWeight: true) == progressOnMain(detail, byWeight: true))
            #expect(page.progress(byWeight: false) == progressOnMain(detail, byWeight: false))
        }
    }

    /// The page keeps moments, not days, so what is written from it follows the device's time zone.
    @Test(arguments: ["UTC", "Europe/Stockholm", "Pacific/Auckland", "America/St_Johns"])
    func theDaysFollowTheTimeZone(name: String) throws {
        let zone = try #require(TimeZone(identifier: name))
        let detail = Self.detail(count: 100)
        let starts = Dictionary(uniqueKeysWithValues: detail.sessions.map { ($0.workoutId, $0.startedAt) })
        for charted in LiftPage(detail).progress(byWeight: true) {
            let start = try #require(starts[charted.workoutId])
            #expect(formatDate(charted.point.at, template: "yMMMd", timeZone: zone)
                == formatDate(start, template: "yMMMd", timeZone: zone))
        }
    }
}

/// How the screen worked out the chart's points before, reading every date each time.
private func progressOnMain(_ detail: ExerciseDetail, byWeight: Bool) -> [StrengthChartPoint] {
    let points: [StrengthChartPoint] = byWeight
        ? detail.sessions.compactMap { session in
            guard let kg = heaviestWorkingKg(session), let at = KondisDate.parse(session.startedAt) else { return nil }
            return StrengthChartPoint(workoutId: session.workoutId, point: ProgressPoint(at: at, value: kg))
        }
        : detail.e1rmSeries.compactMap { estimate in
            KondisDate.parse(estimate.startedAt).map {
                StrengthChartPoint(workoutId: estimate.workoutId, point: ProgressPoint(at: $0, value: estimate.e1rm))
            }
        }
    return points.sorted { $0.point.at < $1.point.at }
}

/// And the newest estimated max.
private func latestOnMain(_ detail: ExerciseDetail) -> E1rmPoint? {
    detail.e1rmSeries.max {
        (KondisDate.parse($0.startedAt) ?? .distantPast) < (KondisDate.parse($1.startedAt) ?? .distantPast)
    }
}
