package app.kondis.strength

import app.kondis.model.Coordinates
import app.kondis.model.SocialUser
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

@Serializable
data class StrengthExercise(
    val id: String,
    val name: String,
    val equipment: String,
    val measure: String,
    val archived: Boolean = false,
    val useCount: Int = 0,
    val preference: ExercisePreference? = null,
)

@Serializable
data class ExercisePreference(
    val restSeconds: Int? = null,
    val barKg: Double? = null,
    val incrementKg: Double? = null,
    /** The scale the lifter rates sets of this exercise on: "rpe", "rir" or "none". */
    val effort: String? = null,
    /** The lifter's own warm-up steps for this exercise; null for the usual ones. */
    val warmupScheme: List<WarmupStep>? = null,
)

@Serializable
data class PlateStock(
    val weightKg: Double,
    val count: Int,
)

@Serializable
data class StrengthPreferences(
    val defaultRestSeconds: Int = 120,
    /** The rest timer is opt in, as in StrengthLog: off, no timer shows and none starts after a set. */
    val restTimer: Boolean = false,
    val autoStartRest: Boolean = true,
    val barKg: Double = 20.0,
    val collarKg: Double = 0.0,
    val plates: List<PlateStock> = listOf(25.0, 20.0, 15.0, 10.0, 5.0, 2.5, 1.25).map { PlateStock(it, 2) },
    /** The lifter's gyms for the plate calculator. Empty in a workout cached before gyms: see [gymList]. */
    val gyms: List<Gym> = emptyList(),
    val e1rmFormula: String = "epley",
    val keepScreenOn: Boolean = true,
)

/**
 * A plate a gym has, in the gym's unit. [count] is how many it owns in all, a side gets half, and null is no
 * limit. [color] is a `#rrggbb` the lifter picked, or null for the usual colour of that weight.
 */
@Serializable
data class GymPlate(
    val weight: Double,
    val count: Int? = null,
    val color: String? = null,
)

/**
 * One gym's equipment, as a StrengthLog plate profile, every weight in [unit]. [bar] is the bar the calculator
 * starts on, [collar] one collar's weight, counted while [collarOn]. A null [name] shows the app's own name for a
 * gym in that unit. One gym per unit is [active]: sets in that unit load from it.
 */
@Serializable
data class Gym(
    val id: String,
    val name: String? = null,
    val unit: String = "kg",
    val active: Boolean = false,
    val bars: List<Double> = emptyList(),
    val bar: Double = 20.0,
    val plates: List<GymPlate> = emptyList(),
    val collar: Double = 0.0,
    val collarOn: Boolean = false,
)

@Serializable
data class StrengthSet(
    val id: String,
    val position: Double,
    val kind: String = "working",
    val weightKg: Double? = null,
    val enteredUnit: String = "kg",
    val reps: Int? = null,
    val durationSeconds: Int? = null,
    val distanceM: Double? = null,
    val rpe: Double? = null,
    val rir: Int? = null,
    val failed: Boolean = false,
    val maxReps: Boolean = false,
    val note: String? = null,
    val completedAt: String? = null,
    val targetWeightKg: Double? = null,
    val targetReps: Int? = null,
    /** The RPE a routine or an earlier session asked for. The lifter's own goes in [rpe]. */
    val targetRpe: Double? = null,
)

@Serializable
data class StrengthBlock(
    val id: String,
    val exerciseId: String,
    val position: Double,
    val supersetKey: String? = null,
    val restSeconds: Int? = null,
    val note: String? = null,
    val sets: List<StrengthSet> = emptyList(),
)

@Serializable
data class StrengthRecord(
    val setId: String,
    val exerciseId: String,
    val kind: String,
    val value: Double,
)

@Serializable
data class StrengthSummary(
    val durationSeconds: Int,
    /** Sets past the warm-up with reps done, failed ones included. */
    val workingSets: Int,
    val reps: Int,
    val volumeKg: Double,
    val recordCount: Int,
    val workoutId: String? = null,
    val topSets: List<StrengthTopSet> = emptyList(),
    val records: List<StrengthSummaryRecord> = emptyList(),
    val exercises: List<StrengthSummaryLift> = emptyList(),
    val year: Int? = null,
    /** "kg" or "lb" when every weighted set was entered in that unit; null when they differ. */
    val weightUnit: String? = null,
    val exerciseCount: Int? = null,
    /** Every set checked off, warm-ups and failed sets included; null from a server that predates it. */
    val setCount: Int? = null,
) {
    /** The sets to show: every set checked off, or the working sets from an older server. */
    val sets: Int get() = setCount ?: workingSets
}

/** A record the workout beat, with the set that beat it. */
@Serializable
data class StrengthSummaryRecord(
    val exerciseId: String,
    val exerciseName: String,
    val kind: String,
    val weightKg: Double,
    val reps: Int,
)

/** A lift in a finished workout with its completed working sets, and where its heaviest set ranks that year. */
@Serializable
data class StrengthSummaryLift(
    val exerciseId: String,
    val exerciseName: String,
    val equipment: String,
    val barKg: Double? = null,
    val sets: List<StrengthSummarySet> = emptyList(),
    val yearRank: Int? = null,
)

@Serializable
data class StrengthSummarySet(
    val weightKg: Double? = null,
    val reps: Int,
)

@Serializable
data class StrengthTopSet(
    val exerciseName: String,
    val weightKg: Double,
    val reps: Int,
)

@Serializable
data class StrengthLiveSet(
    val exerciseName: String,
    val weightKg: Double? = null,
    val enteredUnit: String = "kg",
    val reps: Int? = null,
)

@Serializable
data class StrengthLiveExercise(
    val exerciseName: String,
    val marks: List<String>,
)

@Serializable
data class StrengthLiveProgress(
    val workoutId: String,
    val workoutName: String,
    val pausedSeconds: Int = 0,
    val pausedAt: String? = null,
    val lastSet: StrengthLiveSet? = null,
    val setsDone: Int,
    val setsPlanned: Int,
    val exercises: List<StrengthLiveExercise> = emptyList(),
)

@Serializable
data class StrengthLiveActivity(
    val id: String,
    val startedAt: String,
    val status: String,
    val athlete: SocialUser? = null,
    val strength: StrengthLiveProgress? = null,
)

@Serializable
data class StrengthViewSet(
    val kind: String,
    val weightKg: Double? = null,
    val reps: Int? = null,
    val durationSeconds: Int? = null,
    val distanceM: Double? = null,
    val failed: Boolean = false,
    val maxReps: Boolean = false,
    val records: List<String> = emptyList(),
    val enteredUnit: String = "kg",
    val rpe: Double? = null,
    val rir: Int? = null,
)

@Serializable
data class StrengthViewBlock(
    val exerciseId: String? = null,
    val exerciseName: String,
    val sets: List<StrengthViewSet>,
    // Null from a server too old to send them; the summary's lift stands in.
    val equipment: String? = null,
    val barKg: Double? = null,
)

@Serializable
data class StrengthLiveView(
    val athlete: SocialUser,
    val name: String,
    val startedAt: String,
    val activityId: String? = null,
    val blocks: List<StrengthViewBlock>,
)

@Serializable
data class StrengthWorkout(
    val id: String,
    val name: String,
    val status: String = "finished",
    val startedAt: String,
    val pausedAt: String? = null,
    val pausedSeconds: Int = 0,
    val restStartedAt: String? = null,
    val restEndsAt: String? = null,
    val activityId: String? = null,
    val notes: String? = null,
    val feeling: Int? = null,
    val sleep: Int? = null,
    val calories: Int? = null,
    val stress: Int? = null,
    val revision: Int = 0,
    val summary: StrengthSummary? = null,
    val blocks: List<StrengthBlock> = emptyList(),
    val records: List<StrengthRecord> = emptyList(),
    /** Where the workout is done, from the phone's position when it started. Null until a fix arrives. */
    val location: Coordinates? = null,
)

@Serializable
data class PreviousStrengthSet(
    val kind: String,
    val weightKg: Double? = null,
    val enteredUnit: String = "kg",
    val reps: Int? = null,
    val durationSeconds: Int? = null,
    val distanceM: Double? = null,
    val rpe: Double? = null,
    val rir: Int? = null,
)

@Serializable
data class PreviousStrengthSession(
    val exerciseId: String,
    val sets: List<PreviousStrengthSet>,
)

@Serializable
data class RepsAtWeight(
    val weightKg: Double,
    val reps: Int,
)

@Serializable
data class StrengthBests(
    val exerciseId: String,
    val e1rm: Double? = null,
    val heaviestKg: Double? = null,
    val repsByWeight: List<RepsAtWeight> = emptyList(),
)

@Serializable
data class StrengthContext(
    val exercises: List<StrengthExercise> = emptyList(),
    val previous: List<PreviousStrengthSession> = emptyList(),
    val bests: List<StrengthBests> = emptyList(),
    val preferences: StrengthPreferences = StrengthPreferences(),
)

@Serializable
data class StrengthExerciseContext(
    val exercise: StrengthExercise,
    val previous: PreviousStrengthSession? = null,
    val bests: StrengthBests,
)

@Serializable
data class StrengthDocument(
    val workout: StrengthWorkout,
    val context: StrengthContext,
)

@Serializable
data class ActiveStrength(
    val active: StrengthDocument? = null,
)

@Serializable
data class StrengthHistory(
    val workouts: List<StrengthWorkout>,
    val nextCursor: String? = null,
)

@Serializable
data class StartStrength(
    val id: String,
    val startedAt: String,
    val timezoneOffsetMinutes: Int,
    val routineId: String? = null,
    val repeatWorkoutId: String? = null,
)

@Serializable
data class FinishStrength(
    val endedAt: String,
    val name: String,
    val notes: String?,
    val feeling: Int?,
    val sleep: Int? = null,
    val calories: Int? = null,
    val stress: Int? = null,
)

/**
What the finish page asks, each 1 to 5 or null when left alone: how the workout felt, last night's sleep, calories over
the last day (3 is balance) and stress in life right now (5 is relaxed).
*/
data class StrengthCheckIn(
    val feeling: Int? = null,
    val sleep: Int? = null,
    val calories: Int? = null,
    val stress: Int? = null,
)

@Serializable
data class StrengthOps(
    val ops: List<JsonObject>,
)

@Serializable
data class StrengthRoutine(
    val id: String,
    val name: String,
    val notes: String? = null,
    val plan: JsonObject,
)

@Serializable
data class StrengthCatalog(
    val exercises: List<StrengthExercise> = emptyList(),
    val routines: List<StrengthRoutine> = emptyList(),
    val history: List<StrengthWorkout> = emptyList(),
    val contexts: Map<String, StrengthExerciseContext> = emptyMap(),
)
