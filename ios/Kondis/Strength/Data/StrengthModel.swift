import Foundation
import KondisCore
import Observation

/// What the active-workout screen can ask for; StrengthModel does the work, previews stub it.
protocol StrengthActions: AnyObject {
    func addExercise(id: String, copy: Bool)
    func edit(_ block: StrengthBlock, _ updated: StrengthSet)
    func removeSet(_ id: String)
    func removeExercise(_ id: String)
    /// Saves an exercise's own fields: its comment and its rest time.
    func editExercise(_ block: StrengthBlock)
    func moveExercise(_ block: StrengthBlock, up: Bool)
    func moveSet(_ block: StrengthBlock, _ set: StrengthSet, up: Bool)
    func addSet(_ block: StrengthBlock, kind: String)
    /// Replaces the block's open warm-ups with steps up to its first working set.
    func warmUp(_ block: StrengthBlock)
    @discardableResult
    func toggle(_ block: StrengthBlock, _ set: StrengthSet) -> String?
    func pause(_ paused: Bool)
    func rest(_ seconds: Int)
    /// Turns the rest timer on or off for every workout; off also stops a rest that runs.
    func restTimer(_ on: Bool)
    /// Saves the lifter's gyms for the plate calculator, all of them.
    func saveGyms(_ gyms: [Gym])
    func finish(
        name: String,
        notes: String,
        checkIn: StrengthCheckIn,
        complete: Bool,
        onSaved: @escaping (String) -> Void
    )
    func discard()
}

extension StrengthActions {
    func addSet(_ block: StrengthBlock) { addSet(block, kind: "working") }
}

/// The strength workout on the record tab (the Android client's StrengthViewModel): the cached snapshot of the
/// signed-in account, whether an action that needs the server runs, and the error the last one left. Edits apply
/// to the cached workout at once and reach the server when they can.
@Observable
final class StrengthModel: StrengthActions {
    private(set) var snapshot = StrengthSnapshot()
    private(set) var busy = false
    /// Cleared by the screen once shown, or by the next action.
    var error: ActionError?

    private let repository: StrengthRepository
    /// The edit before, so edits reach the queue in the order they were made.
    @ObservationIgnored private var lastEdit: Task<Void, Never>?
    /// Workouts this launch is finding the place of, and those it queued one for: an older server drops the
    /// place, and the workout must not be sent it again and again.
    @ObservationIgnored private var locating: Set<String> = []
    @ObservationIgnored private var located: Set<String> = []

    init(repository: StrengthRepository = .shared) {
        self.repository = repository
    }

    /// The lifter's own weight unit, "kg" or "lb", for sets nothing else decides.
    private var appUnit: String { AppModel.shared.units.weightUnit }

    /// Follows the cached workout, refreshes it and the catalog, and refreshes again when the workout changes on
    /// another device. Call from `.task {}`; it returns when that task is cancelled.
    func load() async {
        guard let account = AppModel.shared.settings.accountKey else { return }
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.follow(account) }
            group.addTask { await self.refreshCatalog() }
            group.addTask { await self.refreshActive() }
            group.addTask { await self.watchEvents() }
        }
    }

    func start(routineId: String? = nil, repeatId: String? = nil) {
        // The workout notes where it is done (see `locate`); the question comes now, while the lifter starts
        // one, and the start does not wait for the answer.
        StrengthLocator.shared.requestAccessIfNeeded()
        action("strength_start_failed") {
            try await self.repository.start(routineId: routineId, repeatWorkoutId: repeatId)
        }
    }

    func addExercise(id: String, copy: Bool) {
        action("strength_add_exercise_failed") { try await self.repository.addExercise(id: id, copy: copy) }
    }

    func edit(_ block: StrengthBlock, _ updated: StrengthSet) { apply([setUpsert(block.id, updated)]) }

    func removeSet(_ id: String) { apply([removeStrengthItem("set.delete", id)]) }

    func removeExercise(_ id: String) { apply([removeStrengthItem("block.delete", id)]) }

    func editExercise(_ block: StrengthBlock) { apply([blockUpsert(block)]) }

    func moveExercise(_ block: StrengthBlock, up: Bool) {
        guard let blocks = snapshot.document?.workout.blocks else { return }
        let ops = moveBlockOps(blocks, block, up: up)
        if !ops.isEmpty { apply(ops) }
    }

    func moveSet(_ block: StrengthBlock, _ set: StrengthSet, up: Bool) {
        let ops = moveSetOps(block, set, up: up)
        if !ops.isEmpty { apply(ops) }
    }

    /// A new set after the last of its kind, with that set's weight and reps; a warm-up goes before the first
    /// working set.
    func addSet(_ block: StrengthBlock, kind: String) {
        let last = block.sets.last { $0.kind == kind }
        let unit = last?.enteredUnit ?? snapshot.document.map { workoutUnit($0.workout, appUnit) } ?? appUnit
        let position: Double
        if kind == "warmup" {
            let first = block.sets.first { $0.kind != "warmup" }?.position ?? 1.0
            position = ((last?.position ?? (first - 1)) + first) / 2
        } else {
            position = (block.sets.last?.position ?? 0.0) + 1
        }
        edit(block, StrengthSet(
            id: strengthId(),
            position: position,
            kind: kind,
            weightKg: last?.weightKg,
            enteredUnit: unit,
            reps: last?.reps
        ))
    }

    func warmUp(_ block: StrengthBlock) {
        guard let document = snapshot.document,
              let plan = warmupPlan(
                  block,
                  exercise: document.context.exercises.first { $0.id == block.exerciseId },
                  preferences: document.context.preferences
              )
        else { return }
        apply(warmupOps(plan, blockId: block.id))
    }

    /// Checks a set off, filling empty values from the set's targets. Returns the field that is still missing
    /// ("weight" or "reps") instead, so the screen can ask for it; the set then stays open.
    @discardableResult
    func toggle(_ block: StrengthBlock, _ set: StrengthSet) -> String? {
        guard let document = snapshot.document else { return nil }
        guard set.completedAt == nil else {
            var reopened = set
            reopened.completedAt = nil
            apply([setUpsert(block.id, reopened)])
            return nil
        }
        let exercise = document.context.exercises.first { $0.id == block.exerciseId }
        let measure = exercise?.measure
        let weightKg = set.weightKg ?? set.targetWeightKg
        let reps = set.reps ?? set.targetReps
        if ["weight_reps", "weight_duration"].contains(measure), weightKg == nil { return "weight" }
        if ["weight_reps", "bodyweight_reps", "reps"].contains(measure), reps == nil { return "reps" }
        var done = set
        done.completedAt = KondisDate.string(from: Date())
        done.weightKg = weightKg
        done.reps = reps
        let op = setUpsert(block.id, done)
        let preferences = document.context.preferences
        if set.kind != "warmup", preferences.restTimer, preferences.autoStartRest {
            let seconds = block.restSeconds ?? exercise?.preference?.restSeconds ?? preferences.defaultRestSeconds
            apply([op, restEdit(seconds)])
        } else {
            apply([op])
        }
        return nil
    }

    func pause(_ paused: Bool) { apply([pauseEdit(paused)]) }

    func rest(_ seconds: Int) { apply([restEdit(seconds)]) }

    func restTimer(_ on: Bool) {
        if !on, snapshot.document?.workout.restEndsAt != nil { rest(0) }
        action("could_not_save_preferences") { try await self.repository.setRestTimer(on) }
    }

    func saveGyms(_ gyms: [Gym]) {
        // Not `action`: a tap on a chip must not wait for the save before it, nor be dropped while one runs.
        Task {
            do {
                try await repository.saveGyms(gyms)
            } catch {
                fail("could_not_save_gyms", error)
            }
        }
    }

    /// Saves the workout, first checking off the sets still open when `complete` is true (the server drops open
    /// sets). `onSaved` gets the finished workout's activity id.
    func finish(
        name: String,
        notes: String,
        checkIn: StrengthCheckIn,
        complete: Bool,
        onSaved: @escaping (String) -> Void
    ) {
        action("strength_finish_failed") {
            guard let workout = self.snapshot.document?.workout else { return }
            // Edits made just before must be queued before the finish sends the queue.
            _ = await self.lastEdit?.value
            let now = KondisDate.string(from: Date())
            if complete {
                let ops = workout.blocks.flatMap { block in
                    block.sets.filter { $0.completedAt == nil }.map { set in
                        var done = set
                        done.completedAt = now
                        return setUpsert(block.id, done)
                    }
                }
                try await self.repository.edit(workout.id, ops)
            }
            let trimmed = notes.trimmingCharacters(in: .whitespacesAndNewlines)
            let result = try await self.repository.finish(id: workout.id, FinishStrength(
                endedAt: now,
                name: name,
                notes: trimmed.isEmpty ? nil : notes,
                feeling: checkIn.feeling,
                sleep: checkIn.sleep,
                calories: checkIn.calories,
                stress: checkIn.stress
            ))
            if let activityId = result.workout.activityId { onSaved(activityId) }
        }
    }

    func discard() {
        action("strength_discard_failed") {
            guard let id = self.snapshot.document?.workout.id else { return }
            try await self.repository.discard(id: id)
        }
    }

    /// Saves where the active workout `workoutId` is done, once: one fix, queued like any edit so it reaches
    /// the server when it can. Runs while the workout shows; without a fix it tries again a few times, and it
    /// never asks for access (starting a workout does) nor holds anything up.
    func locate(workoutId: String) async {
        guard !locating.contains(workoutId) else { return }
        locating.insert(workoutId)
        defer { locating.remove(workoutId) }
        let locator = StrengthLocator.shared
        var attempts = 0
        while attempts < 3, !Task.isCancelled,
              needsLocation(snapshot.document?.workout, workoutId, sent: located) {
            switch locator.access {
            case .denied:
                return
            case .notDetermined:
                // The question from the start is still on screen; a workout opened later goes without.
                guard locator.askedForAccess else { return }
                try? await Task.sleep(for: .seconds(1))
                continue
            case .granted, .reducedAccuracy:
                break
            }
            attempts += 1
            if let position = await locator.position() {
                do {
                    if try await repository.locate(workoutId, position, sent: located) { located.insert(workoutId) }
                } catch {
                    logFailure("Could not save where the workout is done", error)
                }
                return
            }
            if attempts < 3 { try? await Task.sleep(for: .seconds(30)) }
        }
    }

    // MARK: Work

    /// Queues `ops` on the active workout, after the edits before them.
    private func apply(_ ops: [[String: JSONValue]]) {
        guard let workoutId = snapshot.document?.workout.id else { return }
        let previous = lastEdit
        lastEdit = Task {
            _ = await previous?.value
            do {
                try await repository.edit(workoutId, ops)
            } catch {
                fail("strength_save_edits_failed", error)
            }
        }
    }

    /// Runs an action that needs the server, one at a time; `busy` while it runs.
    private func action(_ errorKey: String, _ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await work()
            } catch {
                fail(errorKey, error)
            }
        }
    }

    /// Shows `errorKey` with the reason `error` gives, and logs it, since the message alone cannot say why.
    private func fail(_ errorKey: String, _ error: Error) {
        guard !isCancellation(error) else { return }
        logFailure("Strength action failed (\(errorKey))", error)
        self.error = error.toActionError(errorKey)
    }

    /// Runs `work`, logging a failure; the cached workout stays available through a connection loss.
    private func recover(_ what: String, _ work: () async throws -> Void) async {
        do {
            try await work()
        } catch {
            logFailure("Could not \(what)", error)
        }
    }

    private func refreshCatalog() async {
        await recover("refresh the exercise catalog") { try await repository.refreshCatalog() }
    }

    private func refreshActive() async {
        await recover("refresh the active workout") { try await repository.refreshActive() }
    }

    private func follow(_ account: String) async {
        for await next in repository.observe(account) {
            snapshot = next
        }
    }

    /// A workout finished or discarded elsewhere, on the web say, closes here too; a newer revision from
    /// another device replaces the one here.
    private func watchEvents() async {
        for await event in StrengthEvents.observe() {
            let local = snapshot.document?.workout
            let newer = local.map { local in
                local.id == event.activityId && (
                    (event.revision ?? 0) > local.revision ||
                        ["finished", "discarded"].contains(event.status ?? "")
                )
            } ?? true
            if event.type == "connected" || (event.type == "strength-workout.updated" && newer) {
                await refreshActive()
            }
        }
    }
}
