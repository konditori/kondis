import Foundation
import Testing
@testable import KondisCore

struct StrengthCoachingTests {
    private let squat = StrengthExercise(id: "squat", name: "Squat", equipment: "barbell", measure: "weight_reps")

    private func block(_ sets: StrengthSet...) -> StrengthBlock {
        StrengthBlock(id: "b", exerciseId: "squat", position: 1.0, sets: sets)
    }

    @Test func warmsUpToTheFirstWorkingSetFromTheBarByTheSmallestPlates() throws {
        let plan = try #require(warmupPlan(
            block(StrengthSet(id: "a", position: 1.0, weightKg: 102.5, reps: 5), StrengthSet(id: "c", position: 2.0)),
            exercise: squat,
            preferences: StrengthPreferences()
        ))
        #expect(plan.working == 102.5)
        #expect(plan.removed.isEmpty)
        #expect(plan.sets.map(\.weightKg) == [20.0, 40.0, 60.0, 75.0, 85.0])
        #expect(plan.sets.map(\.reps) == [10, 5, 3, 2, 1])
        #expect(plan.sets.allSatisfy { $0.kind == "warmup" && $0.enteredUnit == "kg" })
        let positions = plan.sets.map(\.position)
        #expect(positions == positions.sorted() && positions.allSatisfy { $0 > 0 && $0 < 1 })
    }

    @Test func keepsDoneWarmupsAndReplacesOpenOnes() throws {
        let plan = try #require(warmupPlan(
            block(
                StrengthSet(id: "w1", position: 0.2, kind: "warmup", weightKg: 20.0, reps: 10, completedAt: "2026-12-07T10:00:00Z"),
                StrengthSet(id: "w2", position: 0.4, kind: "warmup", weightKg: 50.0, reps: 5, completedAt: "2026-12-07T10:02:00Z"),
                StrengthSet(id: "w3", position: 0.6, kind: "warmup", weightKg: 70.0, reps: 3),
                StrengthSet(id: "a", position: 1.0, targetWeightKg: 102.5, targetReps: 5)
            ),
            exercise: squat,
            preferences: StrengthPreferences()
        ))
        #expect(plan.removed == ["w3"])
        #expect(plan.sets.map(\.weightKg) == [60.0, 75.0, 85.0])
        #expect(plan.sets.allSatisfy { $0.position > 0.4 && $0.position < 1.0 })
        let ops = warmupOps(plan, blockId: "b")
        #expect(ops.first?["type"]?.stringValue == "set.delete")
        #expect(ops.count == 4)
    }

    @Test func liftsWithoutABarStepByTheExercisesIncrementInTheSetsUnit() throws {
        let press = StrengthExercise(
            id: "db", name: "Dumbbell press", equipment: "dumbbell", measure: "weight_reps",
            preference: ExercisePreference(incrementKg: 2.5)
        )
        let plan = try #require(warmupPlan(
            StrengthBlock(id: "b", exerciseId: "db", position: 1.0, sets: [StrengthSet(id: "a", position: 1.0, weightKg: 30.0, reps: 8)]),
            exercise: press,
            preferences: StrengthPreferences()
        ))
        #expect(plan.sets.map(\.weightKg) == [10.0, 17.5, 22.5, 25.0])
    }

    @Test func noWarmupsWithoutAWeightedWorkingSetOrForTimedLifts() {
        #expect(warmupPlan(block(StrengthSet(id: "a", position: 1.0, reps: 5)), exercise: squat, preferences: StrengthPreferences()) == nil)
        #expect(warmupPlan(
            block(StrengthSet(id: "a", position: 1.0, weightKg: 20.0, reps: 5)),
            exercise: squat,
            preferences: StrengthPreferences()
        ) == nil)
        let plank = StrengthExercise(id: "plank", name: "Plank", equipment: "bodyweight", measure: "weight_duration")
        #expect(warmupPlan(
            block(StrengthSet(id: "a", position: 1.0, weightKg: 20.0)),
            exercise: plank,
            preferences: StrengthPreferences()
        ) == nil)
    }

    @Test func effortReadsOnTheSetsScaleThenTheBlocksThenTheExercises() {
        let open = StrengthSet(id: "a", position: 1.0)
        let rated = StrengthSet(id: "b", position: 2.0, rir: 2)
        #expect(effortScale(open, in: block(open), exercise: squat) == "rpe")
        #expect(loggedScale(open, in: block(open), exercise: squat) == nil)
        #expect(effortScale(open, in: block(open, rated), exercise: squat) == "rir")
        var rir = squat
        rir.preference = ExercisePreference(effort: "rir")
        #expect(loggedScale(open, in: block(open), exercise: rir) == "rir")
        let target = StrengthSet(id: "c", position: 1.0, targetRpe: 8.0)
        #expect(loggedScale(target, in: block(target), exercise: squat) == "rpe")
        #expect(effortNumber(8.0) == "8")
        #expect(effortNumber(8.5) == "8.5")
    }

    @Test func aSetSendsItsTargetRpeOnlyWhenItHasOne() {
        #expect(setUpsert("b", StrengthSet(id: "a", position: 1.0))["targetRpe"] == nil)
        let op = setUpsert("b", StrengthSet(id: "a", position: 1.0, targetRpe: 8.5))
        #expect(op["targetRpe"]?.doubleValue == 8.5)
        let workout = StrengthWorkout(
            id: "w", name: "Legs", startedAt: "2026-12-07T10:00:00Z",
            blocks: [StrengthBlock(id: "b", exerciseId: "squat", position: 1.0)]
        )
        #expect(applyStrengthOp(workout, op).blocks.first?.sets.first?.targetRpe == 8.5)
    }

    @Test func statsCompareASetWithTheBestsFromBeforeTheWorkout() throws {
        let set = StrengthSet(id: "a", position: 1.0, weightKg: 95.0, reps: 6, rpe: 9.0)
        let document = StrengthDocument(
            workout: StrengthWorkout(id: "w", name: "Legs", startedAt: "2026-12-07T10:00:00Z", blocks: [block(set)]),
            context: StrengthContext(bests: [StrengthBests(
                exerciseId: "squat", e1rm: 116.67, heaviestKg: 100.0, repsByWeight: [RepsAtWeight(100.0, 5)]
            )])
        )
        let stats = try #require(liftStats(document, block(set), set))
        #expect(stats.hasHistory)
        #expect(stats.stats.percentOfBest == 98)
        #expect(stats.stats.bestReps == 5)
        let warmup = StrengthSet(id: "w", position: 0.5, kind: "warmup", weightKg: 60.0, reps: 5)
        #expect(liftStats(document, block(warmup), warmup) == nil)
        let fresh = StrengthDocument(workout: document.workout, context: StrengthContext())
        #expect(liftStats(fresh, block(set), set)?.hasHistory == false)
    }
}
