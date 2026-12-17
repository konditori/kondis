import Foundation
import Testing
@testable import KondisCore

/// The server's shared fixtures, so the app's estimates and plate loads match the server's.
private struct Fixtures: Decodable {
    struct Estimate: Decodable {
        var weightKg: Double
        var reps: Int
        var formula: String
        var expected: Double?
    }

    struct Plates: Decodable {
        struct Expected: Decodable {
            var perSide: [PlateStock]
            var totalKg: Double
            var shortKg: Double
        }

        var name: String
        var targetKg: Double
        var barKg: Double
        var collarKg: Double
        var plates: [PlateStock]
        var expected: Expected
    }

    struct Warmup: Decodable {
        struct Set: Decodable {
            var weightKg: Double
            var reps: Int
        }

        var workingKg: Double
        var barKg: Double
        var smallestPlateKg: Double
        var expected: [Set]
    }

    struct Effort: Decodable {
        var weightKg: Double
        var reps: Int
        var rpe: Double?
        var rir: Int?
        var formula: String
        var expected: Double?
    }

    struct Stats: Decodable {
        struct History: Decodable {
            var e1rm: Double?
            var heaviestKg: Double?
            var repsByWeight: [RepsAtWeight]
        }

        struct Lift: Decodable {
            var weightKg: Double?
            var reps: Int?
            var rpe: Double?
            var rir: Int?
        }

        struct Expected: Decodable {
            var e1rm: Double?
            var effortE1rm: Double?
            var bestE1rm: Double?
            var percentOfBest: Int?
            var bestReps: Int?
        }

        var name: String
        var history: History
        var set: Lift
        var formula: String
        var expected: Expected?
    }

    var e1rm: [Estimate]
    var plates: [Plates]
    var warmups: [Warmup]
    var effort: [Effort]
    var setStats: [Stats]

    static func load() throws -> Fixtures {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("server/src/strength/fixtures.json"))
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }
}

struct StrengthCalcTests {
    @Test func estimatesMatchSharedFixtures() throws {
        for row in try Fixtures.load().e1rm {
            #expect(estimatedMax(row.weightKg, row.reps, row.formula) == row.expected, "\(row)")
        }
    }

    @Test func barbellLoadingMatchesSharedFixtures() throws {
        for row in try Fixtures.load().plates {
            let load = loadPlates(row.targetKg, row.barKg, row.plates, row.collarKg)
            #expect(load.perSide == row.expected.perSide, "\(row.name)")
            #expect(abs(load.totalKg - row.expected.totalKg) < 0.0001, "\(row.name)")
            #expect(abs(load.shortKg - row.expected.shortKg) < 0.0001, "\(row.name)")
        }
    }

    @Test func warmupsMatchSharedFixtures() throws {
        for row in try Fixtures.load().warmups {
            let sets = generateWarmups(row.workingKg, row.barKg, row.smallestPlateKg)
            #expect(sets == row.expected.map { WarmupSet($0.weightKg, $0.reps) }, "\(row.workingKg)")
        }
    }

    @Test func effortEstimatesMatchSharedFixtures() throws {
        for row in try Fixtures.load().effort {
            #expect(estimateWithEffort(row.weightKg, row.reps, rpe: row.rpe, rir: row.rir, row.formula) == row.expected, "\(row)")
        }
    }

    @Test func setStatsMatchSharedFixtures() throws {
        for row in try Fixtures.load().setStats {
            let history = StrengthBests(
                exerciseId: "lift",
                e1rm: row.history.e1rm,
                heaviestKg: row.history.heaviestKg,
                repsByWeight: row.history.repsByWeight
            )
            let stats = setStats(
                history,
                weightKg: row.set.weightKg,
                reps: row.set.reps,
                rpe: row.set.rpe,
                rir: row.set.rir,
                row.formula
            )
            let expected = row.expected.map {
                SetStats(
                    e1rm: $0.e1rm,
                    effortE1rm: $0.effortE1rm,
                    bestE1rm: $0.bestE1rm,
                    percentOfBest: $0.percentOfBest,
                    bestReps: $0.bestReps
                )
            }
            #expect(stats == expected, "\(row.name)")
        }
    }

    @Test func checkingAndUncheckingACachedSetPreservesItsValues() {
        let stamp = "2026-12-06T09:30:00Z"
        let set = StrengthSet(id: "set", position: 1.0, weightKg: 82.5, reps: 5, note: "Keep ribs down")
        let block = StrengthBlock(id: "block", exerciseId: "exercise", position: 1.0, sets: [set])
        let workout = StrengthWorkout(id: "workout", name: "Squat", status: "active", startedAt: stamp, blocks: [block])
        var checked = set
        checked.completedAt = stamp
        let done = applyStrengthOp(workout, setUpsert(block.id, checked))
        #expect(done.blocks.first?.sets.first?.completedAt == stamp)
        #expect(applyStrengthOp(done, setUpsert(block.id, set)) == workout)
    }

    private func records(_ sets: StrengthSet...) -> LocalRecords {
        localRecords(StrengthDocument(
            workout: StrengthWorkout(
                id: "w",
                name: "Legs",
                startedAt: "2026-12-07T10:00:00Z",
                blocks: [StrengthBlock(id: "b", exerciseId: "squat", position: 1.0, sets: sets)]
            ),
            context: StrengthContext()
        ))
    }

    private func set(_ id: String, _ weightKg: Double, _ reps: Int, done: Bool = false, kind: String = "working")
        -> StrengthSet {
        StrengthSet(
            id: id,
            position: Double(id.unicodeScalars.first?.value ?? 0),
            kind: kind,
            weightKg: weightKg,
            reps: reps,
            completedAt: done ? "2026-12-07T10:05:00Z" : nil
        )
    }

    @Test func onlyTheFirstOfIdenticalOpenSetsIsAPendingRecord() {
        #expect(
            records(set("w", 20.0, 10, kind: "warmup"), set("1", 40.0, 5), set("2", 40.0, 5), set("3", 40.0, 5))
                == LocalRecords(pending: ["1"])
        )
    }

    @Test func aDoneFirstSetKeepsItsRecordAndTheSameSetsAfterItGetNone() {
        #expect(
            records(set("1", 40.0, 5, done: true), set("2", 40.0, 5), set("3", 40.0, 5)) == LocalRecords(done: ["1"])
        )
    }

    @Test func aHeavierOpenSetAfterAPlannedOneIsPendingToo() {
        #expect(records(set("1", 40.0, 5), set("2", 45.0, 5)) == LocalRecords(pending: ["1", "2"]))
    }

    @Test func clocksAndWeightsReadAsOnAndroid() {
        #expect(clock(65) == "01:05")
        #expect(clock(3725) == "1:02:05")
        #expect(clock(-3) == "00:00")
        #expect(weightText(102.5) == "102.5")
        #expect(weightText(100.0) == "100")
        #expect(weightText(1.125) == "1.13")
        #expect(weightText(225 * KG_PER_LB / KG_PER_LB) == "225")
        #expect(weightText(nil) == "")
    }

    @Test func workoutTimeLeavesPausesOut() throws {
        let workout = StrengthWorkout(
            id: "w", name: "Legs", status: "active", startedAt: "2026-12-07T10:00:00Z",
            pausedAt: "2026-12-07T10:30:00Z", pausedSeconds: 300
        )
        let now = try #require(KondisDate.parse("2026-12-07T11:00:00Z"))
        #expect(workoutSeconds(workout, now: now) == 25 * 60)
        var running = workout
        running.pausedAt = nil
        #expect(workoutSeconds(running, now: now) == 55 * 60)
    }
}
