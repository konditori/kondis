package app.kondis.strength

import kotlinx.serialization.Serializable

/** A lift's all-time bests, as `GET /strength/bests` lists them, lifts trained most lately first. */
@Serializable
data class LiftBests(
    val exercise: StrengthExercise,
    val e1rm: BestLift? = null,
    val heaviest: BestLift? = null,
    val lastTrainedAt: String? = null,
)

@Serializable
data class BestLift(
    val value: Double,
    val weightKg: Double,
    val reps: Int,
    val workoutId: String,
    val achievedAt: String,
)

/** One lift's records, estimated max over time and every finished session, from `GET /strength/exercises/{id}`. */
@Serializable
data class ExerciseDetail(
    val exercise: StrengthExercise,
    val sessions: List<ExerciseSession> = emptyList(),
    val e1rmSeries: List<E1rmPoint> = emptyList(),
    val heaviest: ExerciseLift? = null,
    val bestE1rm: ExerciseLift? = null,
    val repMaxes: List<ExerciseLift> = emptyList(),
)

@Serializable
data class ExerciseLift(
    val weightKg: Double,
    val reps: Int,
    val workoutId: String,
    val activityId: String? = null,
    val achievedAt: String,
    /** Only on [ExerciseDetail.bestE1rm]. */
    val e1rm: Double? = null,
)

@Serializable
data class E1rmPoint(
    val workoutId: String,
    val activityId: String? = null,
    val startedAt: String,
    val e1rm: Double,
    val weightKg: Double,
    val reps: Int,
)

@Serializable
data class ExerciseSession(
    val workoutId: String,
    val workoutName: String,
    val activityId: String? = null,
    val startedAt: String,
    val sets: List<ExerciseSessionSet> = emptyList(),
    /** "heaviest", "e1rm" or "reps_at_weight": the records the session beat. */
    val records: List<String> = emptyList(),
)

@Serializable
data class ExerciseSessionSet(
    val kind: String,
    val weightKg: Double? = null,
    val reps: Int? = null,
    val durationSeconds: Int? = null,
    val rpe: Double? = null,
    val rir: Int? = null,
    val failed: Boolean = false,
)
