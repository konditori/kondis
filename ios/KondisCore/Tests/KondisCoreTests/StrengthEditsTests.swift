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

    @Test func aSetMarkedMaxRepsIsSentWithTheFlag() {
        var set = sets[1]
        set.maxReps = true
        #expect(setUpsert("block", set)["maxReps"] == .bool(true))
    }

    @Test func anUpsertSendsClearedValuesAsNull() {
        let op = setUpsert("block", sets[1])
        #expect(op["completedAt"] == .null)
        #expect(op["weightKg"] == .null)
        #expect(op["type"] == "set.upsert")
        #expect(op["blockId"] == "block")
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
