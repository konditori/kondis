import Foundation
import Testing
@testable import KondisCore

struct StrengthEditsTests {
    private let sets = [
        StrengthSet(id: "w", position: 0.5, kind: "warmup"),
        StrengthSet(id: "a", position: 1.0),
        StrengthSet(id: "b", position: 2.0),
    ]
    private var block: StrengthBlock { StrengthBlock(id: "block", exerciseId: "squat", position: 1.0, sets: sets) }

    private func positions(_ ops: [[String: JSONValue]]) -> [String: Double] {
        Dictionary(uniqueKeysWithValues: ops.compactMap { op in
            op["id"]?.stringValue.flatMap { id in op["position"]?.doubleValue.map { (id, $0) } }
        })
    }

    @Test func movingASetUpSwapsPlacesWithTheOneBefore() {
        #expect(positions(moveSetOps(block, sets[1], up: true)) == ["a": 0.5, "w": 1.0])
    }

    @Test func theLastSetCannotMoveDown() {
        #expect(moveSetOps(block, sets[2], up: false).isEmpty)
    }

    @Test func movingAnExerciseDownSwapsPlacesWithTheNextOne() {
        let blocks = [block, StrengthBlock(id: "next", exerciseId: "bench", position: 2.0)]
        let ops = moveBlockOps(blocks, block, up: false)
        #expect(positions(ops) == ["block": 2.0, "next": 1.0])
        // A block upsert carries the block's own fields, never its sets.
        #expect(ops.allSatisfy { $0["sets"] == nil })
    }

    @Test func checkingOffTheOpenSetsGivesThemTheirTargets() {
        let at = "2026-12-01T10:00:00Z"
        let planned = StrengthSet(id: "planned", position: 1.0, targetWeightKg: 100, targetReps: 5)
        var changed = StrengthSet(id: "changed", position: 2.0, targetWeightKg: 100, targetReps: 5)
        changed.weightKg = 90
        changed.reps = 8
        var done = StrengthSet(id: "done", position: 3.0, targetWeightKg: 100, targetReps: 5)
        done.completedAt = "2026-12-01T09:00:00Z"
        let blocks = [StrengthBlock(id: "block", exerciseId: "squat", position: 1.0, sets: [planned, changed, done])]

        let ops = completeOpenSetOps(blocks, at: at)

        #expect(ops.map { $0["id"] } == ["planned", "changed"])
        #expect(ops.map { $0["weightKg"]?.doubleValue } == [100, 90])
        #expect(ops.map { $0["reps"]?.doubleValue } == [5, 8])
        #expect(ops.allSatisfy { $0["completedAt"] == .string(at) })

        // After a finish that failed, the workout goes on as it was.
        let workout = StrengthWorkout(id: "workout", name: "Legs", startedAt: "2026-12-01T09:00:00Z", blocks: blocks)
        let completed = ops.reduce(workout, applyStrengthOp)
        #expect(completed.blocks[0].sets.allSatisfy { $0.completedAt != nil })
        #expect(reopenSetOps(blocks).reduce(completed, applyStrengthOp).blocks == blocks)
    }

    @Test func aSetMarkedMaxRepsIsSentWithTheFlag() {
        var set = sets[1]
        set.maxReps = true
        #expect(setUpsert("block", set)["maxReps"] == .bool(true))
    }

    @Test func aTypedValueIsSavedOnTheSetAsItIsNow() throws {
        // The keypad opened on the reps before the new weight was saved and the set was checked off.
        var opened = sets[1]
        opened.weightKg = 80
        opened.reps = 5
        var now = opened
        now.weightKg = 82.5
        now.completedAt = "2026-12-01T10:00:00Z"
        var current = block
        current.sets = [sets[0], now]
        let workout = StrengthWorkout(
            id: "workout", name: "Legs", startedAt: "2026-12-01T09:00:00Z", blocks: [current]
        )

        var typed = opened
        typed.reps = 8
        var expected = now
        expected.reps = 8
        let reps = try #require(workout.withEntry(typed, field: "reps"))
        #expect(reps.block == current)
        #expect(reps.set == expected)

        typed = opened
        typed.weightKg = 85
        typed.enteredUnit = "lb"
        expected = now
        expected.weightKg = 85
        expected.enteredUnit = "lb"
        #expect(workout.withEntry(typed, field: "weight")?.set == expected)
        #expect(workout.withEntry(sets[2], field: "reps") == nil)
    }

    @Test func anUpsertSendsClearedValuesAsNull() {
        let op = setUpsert("block", sets[1])
        #expect(op["completedAt"] == .null)
        #expect(op["weightKg"] == .null)
        #expect(op["type"] == "set.upsert")
        #expect(op["blockId"] == "block")
    }

    @Test func aLocationEditSendsTheCoordinatesAsTheAPIWantsThem() throws {
        let op = locationEdit(GeoPoint(latitude: 57.7089, longitude: 11.9746))
        #expect(op["type"] == "workout.update")
        #expect(op["location"] == ["latitude": 57.7089, "longitude": 11.9746])
        // Only the location: the other fields of a workout update are left out, so they keep their values.
        #expect(Set(op.keys) == ["type", "location"])
        let exact = locationEdit(GeoPoint(latitude: 57.5, longitude: 12.25))
        let json = try String(decoding: KondisJSON.encoder().encode(exact), as: UTF8.self)
        #expect(json == #"{"location":{"latitude":57.5,"longitude":12.25},"type":"workout.update"}"#)
        #expect(locationEdit(nil)["location"] == .null)
    }

    @Test func aLocationEditSetsAndClearsTheWorkoutsPlace() {
        let workout = StrengthWorkout(id: "w", name: "Legs", status: "active", startedAt: "2026-12-07T10:00:00Z")
        let placed = applyStrengthOp(workout, locationEdit(GeoPoint(latitude: 57.7, longitude: 11.97)))
        #expect(placed.location == GeoPoint(latitude: 57.7, longitude: 11.97))
        // Another workout update leaves the place alone.
        #expect(applyStrengthOp(placed, pauseEdit(false)).location == placed.location)
        #expect(applyStrengthOp(placed, locationEdit(nil)).location == nil)
    }

    @Test func onlyTheActiveWorkoutWithoutAPlaceNeedsOne() {
        let workout = StrengthWorkout(id: "w", name: "Legs", status: "active", startedAt: "2026-12-07T10:00:00Z")
        #expect(needsLocation(workout, "w"))
        #expect(!needsLocation(nil, "w"))
        #expect(!needsLocation(workout, "other"))
        #expect(!needsLocation(workout, "w", sent: ["w"]))
        var placed = workout
        placed.location = GeoPoint(latitude: 57.7, longitude: 11.97)
        #expect(!needsLocation(placed, "w"))
        var finished = workout
        finished.status = "finished"
        #expect(!needsLocation(finished, "w"))
    }

    @Test func pausingAndResumingCountsThePause() {
        let workout = StrengthWorkout(id: "w", name: "Legs", status: "active", startedAt: "2026-12-07T10:00:00Z")
        var pause = pauseEdit(true)
        pause["at"] = "2026-12-07T10:10:00.000Z"
        let paused = applyStrengthOp(workout, pause)
        #expect(paused.pausedAt == "2026-12-07T10:10:00.000Z")
        var resume = pauseEdit(false)
        resume["at"] = "2026-12-07T10:12:30.500Z"
        let resumed = applyStrengthOp(paused, resume)
        #expect(resumed.pausedAt == nil)
        #expect(resumed.pausedSeconds == 150)
    }

    @Test func aRestStartsAndStops() throws {
        let workout = StrengthWorkout(id: "w", name: "Legs", status: "active", startedAt: "2026-12-07T10:00:00Z")
        let now = try #require(KondisDate.parse("2026-12-07T10:20:00Z"))
        let resting = applyStrengthOp(workout, restEdit(90, now: now))
        #expect(resting.restStartedAt == "2026-12-07T10:20:00.000Z")
        #expect(resting.restEndsAt == "2026-12-07T10:21:30.000Z")
        let stopped = applyStrengthOp(resting, restEdit(0, now: now))
        #expect(stopped.restStartedAt == nil)
        #expect(stopped.restEndsAt == nil)
    }

    @Test func aBlockUpsertKeepsTheBlocksSets() {
        let workout = StrengthWorkout(
            id: "w",
            name: "Legs",
            status: "active",
            startedAt: "2026-12-07T10:00:00Z",
            blocks: [block]
        )
        var changed = block
        changed.note = "Belt on"
        changed.sets = []
        let result = applyStrengthOp(workout, blockUpsert(changed))
        #expect(result.blocks.first?.note == "Belt on")
        #expect(result.blocks.first?.sets == sets)
    }
}
