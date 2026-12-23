import Foundation
import Testing
@testable import KondisCore

/// The offline queue behind the Train tab: edits made without a connection show at once, survive a restart,
/// stay in order, and are not undone by an older copy from the server.
struct StrengthDaoTests {
    private let account = "https://kondis.example|user"
    private let now = Date(timeIntervalSince1970: 1_765_000_000)

    private func document(_ id: String = "w1", blocks: [StrengthBlock] = []) -> StrengthDocument {
        StrengthDocument(
            workout: StrengthWorkout(
                id: id,
                name: "Legs",
                status: "active",
                startedAt: "2026-12-07T10:00:00Z",
                blocks: blocks
            ),
            context: StrengthContext()
        )
    }

    private let squat = StrengthBlock(id: "b1", exerciseId: "squat", position: 1.0, sets: [
        StrengthSet(id: "s1", position: 1.0, weightKg: 100.0, reps: 5),
    ])

    private func storeURL() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString).appendingPathComponent("strength.json")
    }

    @Test func editsApplyAtOnceAndWaitInOrder() throws {
        var tables = StrengthTables()
        tables.merge(account, document(blocks: [squat]))
        var done = try #require(squat.sets.first)
        done.completedAt = "2026-12-07T10:05:00Z"
        tables.edit(account, "w1", [setUpsert("b1", done), restEdit(90, now: now)], now: now)
        tables.edit(account, "w1", [removeStrengthItem("set.delete", "s1")], now: now)

        let workout = try #require(tables.snapshot(account).document?.workout)
        #expect(workout.blocks.first?.sets.isEmpty == true)
        #expect(workout.restEndsAt != nil)

        let queue = tables.pending(account, "w1")
        #expect(queue.map { $0.payload["type"]?.stringValue } == ["set.upsert", "workout.update", "set.delete"])
        // Each op is stamped later than the one before, even when they are made in the same millisecond.
        #expect(queue.map(\.sequence) == [1_765_000_000_000, 1_765_000_000_001, 1_765_000_000_002])
        #expect(queue.first?.payload["at"] == "2025-12-06T05:46:40.000Z")
        #expect(queue.allSatisfy { $0.payload["opId"]?.stringValue == $0.opId })
    }

    @Test func aWorkoutsPlaceIsQueuedOnceAndNeverAgain() {
        var tables = StrengthTables()
        tables.merge(account, document())
        let gym = GeoPoint(latitude: 57.7089, longitude: 11.9746)
        let first = tables.locate(account, "w1", gym, now: now)
        #expect(first)
        #expect(tables.snapshot(account).document?.workout.location == gym)
        // A second fix, from a relaunch or a retry, finds the place already queued.
        let retry = tables.locate(account, "w1", GeoPoint(latitude: 1, longitude: 2), now: now)
        #expect(!retry)
        let queue = tables.pending(account, "w1")
        #expect(queue.count == 1)
        #expect(queue.first?.payload["type"] == "workout.update")
        #expect(queue.first?.payload["location"] == ["latitude": 57.7089, "longitude": 11.9746])

        // The server's copy from before the edit reached it keeps the queued place.
        tables.merge(account, document())
        let beforeSync = tables.locate(account, "w1", gym, now: now)
        #expect(!beforeSync)
        // Once taken, the server's copy carries it.
        tables.acknowledge(account, "w1", queue.map(\.opId))
        var placed = document()
        placed.workout.location = gym
        tables.merge(account, placed)
        let afterSync = tables.locate(account, "w1", gym, now: now)
        #expect(!afterSync)
        #expect(tables.pending(account, "w1").isEmpty)
    }

    @Test func aPlaceIsNotQueuedForAnotherOrAnAlreadySentWorkout() {
        var tables = StrengthTables()
        tables.merge(account, document())
        let gym = GeoPoint(latitude: 57.7, longitude: 11.97)
        let elsewhere = tables.locate(account, "elsewhere", gym, now: now)
        #expect(!elsewhere)
        // An older server drops the place it was sent; this launch does not send it again.
        let alreadySent = tables.locate(account, "w1", gym, sent: ["w1"], now: now)
        #expect(!alreadySent)
        #expect(tables.pendingOps.isEmpty)
    }

    @Test func editsToAnotherWorkoutAreIgnored() {
        var tables = StrengthTables()
        tables.merge(account, document())
        tables.edit(account, "elsewhere", [pauseEdit(true)], now: now)
        #expect(tables.pendingOps.isEmpty)
    }

    @Test func aServerCopyKeepsTheEditsStillQueued() {
        var tables = StrengthTables()
        tables.merge(account, document(blocks: [squat]))
        tables.edit(account, "w1", [pauseEdit(true)], now: now)
        // The server has not seen the pause yet; its copy must not undo it here.
        tables.merge(account, document(blocks: [squat]))
        #expect(tables.snapshot(account).document?.workout.pausedAt != nil)

        let queue = tables.pending(account, "w1")
        tables.acknowledge(account, "w1", queue.map(\.opId))
        tables.merge(account, document(blocks: [squat]))
        #expect(tables.snapshot(account).document?.workout.pausedAt == nil)
    }

    @Test func anotherWorkoutFromTheServerDropsTheOldQueue() {
        var tables = StrengthTables()
        tables.merge(account, document("w1"))
        tables.edit(account, "w1", [pauseEdit(true)], now: now)
        tables.merge(account, document("w2"))
        #expect(tables.pending(account, "w1").isEmpty)
        #expect(tables.snapshot(account).document?.workout.id == "w2")
        tables.merge(account, nil)
        #expect(tables.snapshot(account).document == nil)
    }

    @Test func addingAnExerciseCopiesItsLastSessionOrStartsOneSetInTheWorkoutsUnit() throws {
        var tables = StrengthTables()
        let bench = StrengthExercise(id: "bench", name: "Bench press", equipment: "barbell", measure: "weight_reps")
        tables.save(StrengthCache(accountKey: account, document: document(blocks: [StrengthBlock(
            id: "b1", exerciseId: "squat", position: 1.0,
            sets: [StrengthSet(id: "s1", position: 1.0, weightKg: 100.0, enteredUnit: "lb", reps: 5)]
        )]), catalog: StrengthCatalog(exercises: [bench])))
        let context = StrengthExerciseContext(
            exercise: bench,
            previous: PreviousStrengthSession(exerciseId: "bench", sets: [
                PreviousStrengthSet(kind: "working", weightKg: 80.0, enteredUnit: "lb", reps: 5, rpe: 8.0),
                PreviousStrengthSet(kind: "working", weightKg: 80.0, enteredUnit: "lb", reps: 4, rir: 1),
            ]),
            bests: StrengthBests(exerciseId: "bench", heaviestKg: 85.0)
        )

        let copied = tables.addExercise(
            account,
            workoutId: "w1",
            exerciseId: "bench",
            copy: true,
            exerciseContext: context,
            fallbackUnit: "kg",
            now: now
        )
        #expect(copied)
        var snapshot = tables.snapshot(account)
        var added = try #require(snapshot.document?.workout.blocks.last)
        #expect(added.exerciseId == "bench")
        #expect(added.position == 2.0)
        #expect(added.sets.map(\.reps) == [5, 4])
        // Last time's effort is a target to aim for, never an effort already logged.
        #expect(added.sets.map(\.targetRpe) == [8.0, 9.0])
        #expect(added.sets.allSatisfy { $0.rpe == nil && $0.rir == nil })
        #expect(snapshot.document?.context.bests.map(\.exerciseId) == ["bench"])
        #expect(snapshot.catalog.contexts["bench"] == context)
        #expect(tables.pending(account, "w1").count == 3)

        let empty = tables.addExercise(
            account,
            workoutId: "w1",
            exerciseId: "bench",
            copy: false,
            exerciseContext: nil,
            fallbackUnit: "kg",
            now: now
        )
        #expect(empty)
        snapshot = tables.snapshot(account)
        added = try #require(snapshot.document?.workout.blocks.last)
        #expect(added.sets.count == 1)
        #expect(added.sets.first?.enteredUnit == "lb")

        let unknown = tables.addExercise(
            account,
            workoutId: "w1",
            exerciseId: "unknown",
            copy: false,
            exerciseContext: nil,
            fallbackUnit: "kg",
            now: now
        )
        #expect(!unknown)
    }

    @Test func finishingClearsTheWorkoutAndLeadsTheHistory() {
        var tables = StrengthTables()
        tables.merge(account, document())
        tables.edit(account, "w1", [pauseEdit(true)], now: now)
        var finished = document()
        finished.workout.status = "finished"
        tables.finished(account, "w1", finished)
        #expect(tables.snapshot(account).document == nil)
        #expect(tables.snapshot(account).catalog.history.map(\.id) == ["w1"])
        #expect(tables.pendingOps.isEmpty)
    }

    @Test func aFreshCatalogKeepsTheExerciseHistories() {
        var tables = StrengthTables()
        let bench = StrengthExercise(id: "bench", name: "Bench press", equipment: "barbell", measure: "weight_reps")
        let context = StrengthExerciseContext(exercise: bench, bests: StrengthBests(exerciseId: "bench"))
        tables.save(account, StrengthSnapshot(catalog: StrengthCatalog(contexts: ["bench": context])))
        tables.saveCatalog(account, StrengthCatalog(exercises: [bench]))
        #expect(tables.snapshot(account).catalog.exercises == [bench])
        #expect(tables.snapshot(account).catalog.contexts["bench"] == context)
    }

    @Test func preferencesChangeOnlyWithAWorkout() {
        var tables = StrengthTables()
        let none = tables.updatePreferences(account) { $0 }
        #expect(none == nil)
        tables.merge(account, document())
        let before = tables.updatePreferences(account) { preferences in
            var changed = preferences
            changed.restTimer = true
            return changed
        }
        #expect(before?.restTimer == false)
        #expect(tables.snapshot(account).document?.context.preferences.restTimer == true)
    }

    @Test func theQueueSurvivesARestart() async throws {
        let url = storeURL()
        let dao = StrengthDao(store: JSONFileStore(url: url))
        let account = account
        let fresh = document(blocks: [squat])
        let now = now
        try await dao.transaction { $0.merge(account, fresh) }
        try await dao.transaction { $0.edit(account, "w1", [pauseEdit(true)], now: now) }

        let restarted = StrengthDao(store: JSONFileStore(url: url))
        #expect(await restarted.pending(account, "w1").count == 1)
        #expect(await restarted.snapshot(account).document?.workout.pausedAt != nil)

        let queued = await restarted.pending(account, "w1").map(\.opId)
        try await restarted.acknowledge(account, "w1", queued)
        #expect(await StrengthDao(store: JSONFileStore(url: url)).pending(account, "w1").isEmpty)
    }

    @Test func observersSeeEveryChange() async throws {
        let dao = StrengthDao(store: JSONFileStore(url: storeURL()))
        let account = account
        let fresh = document()
        var updates = dao.observe(account).makeAsyncIterator()
        #expect(await updates.next()?.document == nil)
        try await dao.transaction { $0.merge(account, fresh) }
        #expect(await updates.next()?.document?.workout.id == "w1")
    }

    @Test func socketEventsAreReadAsTheAndroidClientReadsThem() {
        let update = StrengthRealtimeEvent.parse(
            #"{"type":"strength-workout.updated","workout":{"id":"w1","revision":4,"status":"finished"}}"#
        )
        #expect(update == StrengthRealtimeEvent(
            type: "strength-workout.updated",
            activityId: "w1",
            revision: 4,
            status: "finished"
        ))
        let live = StrengthRealtimeEvent.parse(#"{"type":"live-strength.updated","live":{"progress":{"workoutId":"w2"}}}"#)
        #expect(live?.activityId == "w2")
        #expect(StrengthRealtimeEvent.parse(#"{"type":"activity.updated","activity":{"id":"a"}}"#) == nil)
        #expect(StrengthRealtimeEvent.parse("not json") == nil)
    }

    @Test func eventsAreNewsOnlyWhenTheCacheIsBehind() {
        func event(_ status: String?, _ revision: Int?, id: String = "w1") -> StrengthRealtimeEvent {
            StrengthRealtimeEvent(type: "strength-workout.updated", activityId: id, revision: revision, status: status)
        }
        var cached = document().workout
        cached.revision = 4
        #expect(event("active", 5).isNews(for: cached))
        #expect(!event("active", 4).isNews(for: cached))
        #expect(!event("active", 3).isNews(for: cached))
        #expect(!event("active", nil).isNews(for: cached))
        #expect(!event("active", 5, id: "w2").isNews(for: cached))
        // The end of the workout always counts, and one started elsewhere opens here.
        #expect(event("finished", 4).isNews(for: cached))
        #expect(event("discarded", nil).isNews(for: cached))
        #expect(event("active", 1).isNews(for: nil))
        // Once it has closed here, its end is old news.
        #expect(!event("finished", 5).isNews(for: nil))
    }

    @Test func modelsDecodeWithTheirDefaults() throws {
        let json = #"""
        {"active":{"workout":{"id":"w1","name":"Legs","startedAt":"2026-12-07T10:00:00Z",
          "blocks":[{"id":"b1","exerciseId":"squat","position":1,"sets":[{"id":"s1","position":1}]}]},
          "context":{"preferences":{"restTimer":true}}}}
        """#
        let active = try KondisJSON.decoder().decode(ActiveStrength.self, from: Data(json.utf8))
        let document = try #require(active.active)
        #expect(document.workout.status == "finished")
        #expect(document.workout.blocks.first?.sets.first?.kind == "working")
        #expect(document.workout.blocks.first?.sets.first?.enteredUnit == "kg")
        #expect(document.context.preferences.restTimer)
        #expect(document.context.preferences.defaultRestSeconds == 120)
        #expect(document.context.preferences.plates.count == 7)
    }
}
