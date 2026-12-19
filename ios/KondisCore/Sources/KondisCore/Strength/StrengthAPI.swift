import Foundation

// Strength training's endpoints, mirroring the strength part of the Android client's KondisApi.

extension KondisAPI {
    public func activeStrength() async throws -> ActiveStrength {
        try await call(.get, "strength/workouts/active")
    }

    public func strengthHistory(limit: Int = 20) async throws -> StrengthHistory {
        try await call(.get, "strength/workouts", query: [("limit", String(limit))])
    }

    public func startStrength(_ input: StartStrength) async throws -> StrengthDocument {
        try await call(.post, "strength/workouts", body: input)
    }

    public func strengthWorkout(id: String) async throws -> StrengthDocument {
        try await call(.get, "strength/workouts/\(id.pathSegment)")
    }

    @discardableResult
    public func applyStrengthOps(id: String, _ ops: StrengthOps) async throws -> JSONValue {
        try await call(.post, "strength/workouts/\(id.pathSegment)/ops", body: ops)
    }

    public func finishStrength(id: String, _ input: FinishStrength) async throws -> StrengthDocument {
        try await call(.post, "strength/workouts/\(id.pathSegment)/finish", body: input)
    }

    public func discardStrength(id: String) async throws {
        try await send(.delete, "strength/workouts/\(id.pathSegment)")
    }

    public func strengthExercises() async throws -> [StrengthExercise] {
        try await call(.get, "strength/exercises")
    }

    public func strengthExerciseContext(id: String) async throws -> StrengthExerciseContext {
        try await call(.get, "strength/exercises/\(id.pathSegment)/context")
    }

    /// Every lift's all-time bests, lifts trained most lately first.
    public func strengthBests() async throws -> [LiftBests] {
        try await call(.get, "strength/bests")
    }

    /// One lift's records, estimated max over time and every finished session.
    public func strengthExerciseDetail(id: String) async throws -> ExerciseDetail {
        try await call(.get, "strength/exercises/\(id.pathSegment)")
    }

    public func strengthRoutines() async throws -> [StrengthRoutine] {
        try await call(.get, "strength/routines")
    }

    /// Saves only the preferences in `changes`; the answer holds all of them.
    public func updateStrengthPreferences(_ changes: [String: JSONValue]) async throws -> StrengthPreferences {
        try await call(.patch, "strength/preferences", body: changes)
    }

    public func liveStrengthActivities() async throws -> [StrengthLiveActivity] {
        try await call(.get, "live-activities")
    }

    public func liveStrengthWorkout(id: String) async throws -> StrengthLiveView {
        try await call(.get, "strength/workouts/\(id.pathSegment)/live")
    }
}
