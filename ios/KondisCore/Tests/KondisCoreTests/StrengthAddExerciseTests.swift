import Foundation
import Testing
@testable import KondisCore

/// Adding an exercise to a workout: at once with what the phone knows of its last session, then corrected by the
/// server's answer.
struct StrengthAddExerciseTests {
    private let account = "https://kondis.example|user"
    private let now = Date(timeIntervalSince1970: 1_765_000_000)

    private func document(_ id: String = "w1", blocks: [StrengthBlock] = []) -> StrengthDocument {
        StrengthDocument(
            workout: StrengthWorkout(
                id: id, name: "Legs", status: "active", startedAt: "2026-12-07T10:00:00Z", blocks: blocks
            ),
            context: StrengthContext()
        )
    }

    private let squat = StrengthBlock(id: "b1", exerciseId: "squat", position: 1.0, sets: [
        StrengthSet(id: "s1", position: 1.0, weightKg: 100.0, enteredUnit: "lb", reps: 5),
    ])

    private let bench = StrengthExercise(id: "bench", name: "Bench press", equipment: "barbell", measure: "weight_reps")

    private func history(_ sets: [(Double, Int)]?, heaviest: Double? = nil) -> StrengthExerciseContext {
        StrengthExerciseContext(
            exercise: bench,
            previous: sets.map { sets in
                PreviousStrengthSession(exerciseId: "bench", sets: sets.map {
                    PreviousStrengthSet(kind: "working", weightKg: $0.0, enteredUnit: "lb", reps: $0.1)
                })
            },
            bests: StrengthBests(exerciseId: "bench", heaviestKg: heaviest)
        )
    }

    /// A workout with a squat in pounds, on a phone that knows `stored` of the bench press.
    private func lifting(stored: StrengthExerciseContext? = nil) -> StrengthTables {
        var tables = StrengthTables()
        tables.save(StrengthCache(
            accountKey: account,
            document: document(blocks: [squat]),
            catalog: StrengthCatalog(exercises: [bench], contexts: stored.map { ["bench": $0] } ?? [:])
        ))
        return tables
    }

    private func add(_ tables: inout StrengthTables, copy: Bool = true) throws -> AddedStrengthExercise {
        let added = tables.addExercise(
            account, workoutId: "w1", exerciseId: "bench", copy: copy, fallbackUnit: "kg", now: now
        )
        return try #require(added)
    }

    private func lastBlock(_ tables: StrengthTables) throws -> StrengthBlock {
        try #require(tables.snapshot(account).document?.workout.blocks.last)
    }

    @Test func addingAnExerciseCopiesItsLastSessionOrStartsOneSetInTheWorkoutsUnit() throws {
        let context = StrengthExerciseContext(
            exercise: bench,
            previous: PreviousStrengthSession(exerciseId: "bench", sets: [
                PreviousStrengthSet(kind: "working", weightKg: 80.0, enteredUnit: "lb", reps: 5, rpe: 8.0),
                PreviousStrengthSet(kind: "working", weightKg: 80.0, enteredUnit: "lb", reps: 4, rir: 1),
            ]),
            bests: StrengthBests(exerciseId: "bench", heaviestKg: 85.0)
        )
        var tables = lifting(stored: context)
        let copied = try add(&tables)
        #expect(copied.knowsLastSession)
        var added = try lastBlock(tables)
        #expect(added.exerciseId == "bench")
        #expect(added.position == 2.0)
        #expect(added.sets.map(\.reps) == [5, 4])
        // Last time's effort is a target to aim for, never an effort already logged.
        #expect(added.sets.map(\.targetRpe) == [8.0, 9.0])
        #expect(added.sets.allSatisfy { $0.rpe == nil && $0.rir == nil })
        #expect(tables.snapshot(account).document?.context.bests.map(\.exerciseId) == ["bench"])
        #expect(tables.pending(account, "w1").count == 3)

        _ = try add(&tables, copy: false)
        added = try lastBlock(tables)
        #expect(added.sets.count == 1)
        #expect(added.sets.first?.enteredUnit == "lb")

        let unknown = tables.addExercise(
            account, workoutId: "w1", exerciseId: "unknown", copy: false, fallbackUnit: "kg", now: now
        )
        #expect(unknown == nil)
    }

    @Test func theServersAnswerFillsTheSetsOfAnExerciseNewToThePhone() throws {
        var tables = lifting()
        let added = try add(&tables)
        #expect(!added.knowsLastSession)
        let empty = try #require(try lastBlock(tables).sets.first)
        #expect(try lastBlock(tables).sets.count == 1)
        #expect(empty.weightKg == nil)
        #expect(empty.enteredUnit == "lb")

        let answer = history([(80, 5), (82.5, 4)], heaviest: 85)
        let corrected = tables.correct(account, added, with: answer, now: now)
        #expect(corrected)
        let sets = try lastBlock(tables).sets
        #expect(sets.map(\.weightKg) == [80, 82.5])
        #expect(sets.map(\.position) == [1, 2])
        // The keypad may be open on it.
        #expect(sets.first?.id == empty.id)
        let snapshot = tables.snapshot(account)
        #expect(snapshot.catalog.contexts["bench"] == answer)
        #expect(snapshot.document?.context.bests.map(\.heaviestKg) == [85])
        #expect(snapshot.document?.context.previous.count == 1)
    }

    @Test func theServersAnswerCorrectsTheSetsOfAnOlderSession() throws {
        var tables = lifting(stored: history([(50, 5), (50, 5), (50, 5)]))
        let added = try add(&tables)
        #expect(try lastBlock(tables).sets.map(\.weightKg) == [50, 50, 50])
        // The added sets reach the server before its answer about the exercise does.
        tables.acknowledge(account, "w1", tables.pending(account, "w1").map(\.opId))
        let corrected = tables.correct(account, added, with: history([(60, 5), (50, 5)]), now: now)
        #expect(corrected)
        #expect(try lastBlock(tables).sets.map(\.weightKg) == [60, 50])
        // The set that was right already is not sent again.
        let queue = tables.pending(account, "w1").map { $0.payload["type"]?.stringValue }
        #expect(queue == ["set.upsert", "set.delete"])
    }

    @Test func anAnswerWithNothingNewSendsNothing() throws {
        var tables = lifting(stored: history([(50, 5)]))
        let added = try add(&tables)
        let queue = tables.pending(account, "w1")
        let corrected = tables.correct(account, added, with: history([(50, 5)]), now: now)
        #expect(!corrected)
        #expect(tables.pending(account, "w1") == queue)

        // An exercise never done before stays with its empty set.
        tables = lifting()
        let first = try add(&tables)
        let again = tables.correct(account, first, with: history(nil), now: now)
        #expect(!again)
        #expect(try lastBlock(tables) == first.block)
    }

    @Test func setsChangedBeforeTheAnswerStayAsTheyAre() throws {
        let answer = history([(80, 5), (80, 5)])
        var tables = lifting()
        var added = try add(&tables)
        var typed = try #require(added.block.sets.first)
        typed.weightKg = 70
        tables.edit(account, "w1", [setUpsert(added.block.id, typed)], now: now)
        let corrected = tables.correct(account, added, with: answer, now: now)
        #expect(!corrected)
        #expect(try lastBlock(tables).sets == [typed])
        // The history is still worth keeping, for the records and for next time.
        #expect(tables.snapshot(account).catalog.contexts["bench"] == answer)

        // Nor does an exercise come back that was removed.
        tables = lifting()
        added = try add(&tables)
        tables.edit(account, "w1", [removeStrengthItem("block.delete", added.block.id)], now: now)
        let again = tables.correct(account, added, with: answer, now: now)
        #expect(!again)
        #expect(try lastBlock(tables).id == "b1")
    }

    @Test func withoutCopyingTheAnswerLeavesTheEmptySet() throws {
        var tables = lifting()
        let added = try add(&tables, copy: false)
        let corrected = tables.correct(account, added, with: history([(80, 5)], heaviest: 85), now: now)
        #expect(!corrected)
        #expect(try lastBlock(tables) == added.block)
        #expect(tables.snapshot(account).document?.context.bests.first?.heaviestKg == 85)
    }

    @Test func anAnswerAfterTheWorkoutEndedOnlyKeepsTheHistory() throws {
        var tables = lifting()
        let added = try add(&tables)
        tables.discarded(account, "w1")
        let corrected = tables.correct(account, added, with: history([(80, 5)]), now: now)
        #expect(!corrected)
        #expect(tables.snapshot(account).document == nil)
        #expect(tables.snapshot(account).catalog.contexts["bench"] != nil)

        tables.merge(account, document("w2", blocks: [squat]))
        let again = tables.correct(account, added, with: history([(80, 5)]), now: now)
        #expect(!again)
        #expect(tables.snapshot(account).document?.workout.blocks == [squat])
        #expect(tables.pendingOps.isEmpty)
    }
}
