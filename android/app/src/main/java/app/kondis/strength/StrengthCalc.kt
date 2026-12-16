package app.kondis.strength

import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlin.math.roundToInt

/**
 * Plates on each side and what they add up to. Every weight is in the unit the plates were given in, so a load
 * worked out in pounds is in pounds throughout.
 */
internal data class PlateLoad(
    val perSide: List<PlateStock>,
    val totalKg: Double,
    val shortKg: Double,
)

internal const val KG_PER_LB = 0.45359237

/** A bar in pounds: the lifter's bar rounded to the nearest 5 lb, so 20 kg is the US 45 lb bar. */
internal fun barInLb(barKg: Double): Double = (barKg / KG_PER_LB / 5).roundToInt() * 5.0

/** The bar, plates and collar to load a set with, all in [unit], from a gym of that unit. [collar] is one collar. */
internal data class PlateKit(
    val unit: String,
    val bar: Double,
    val plates: List<GymPlate>,
    val collar: Double = 0.0,
) {
    fun fromKg(kg: Double): Double = if (unit == "lb") kg / KG_PER_LB else kg

    fun toKg(weight: Double): Double = if (unit == "lb") weight * KG_PER_LB else weight

    /** The plates as counts owned, a plate with no limit counted as more than any bar takes. */
    private val stock: List<PlateStock> get() = plates.map { PlateStock(it.weight, it.count ?: UNLIMITED_PLATES) }

    /** The plates for a weight in kilos, the bar alone when there is none. */
    fun load(weightKg: Double?): PlateLoad = loadIn(weightKg?.let(::fromKg) ?: bar)

    /** The plates for a weight in [unit]. */
    fun loadIn(weight: Double): PlateLoad = loadPlates(weight, bar, stock, collar)

    /** The colour the lifter gave plates of [weight], or null for the usual one. */
    fun colour(weight: Double): String? = plates.firstOrNull { it.weight == weight }?.color

    /** [load] with its plates in kilos, for drawings that size and colour plates by kilo. */
    fun drawn(load: PlateLoad): PlateLoad =
        if (unit ==
            "lb"
        ) {
            load.copy(perSide = load.perSide.map { it.copy(weightKg = it.weightKg * KG_PER_LB) })
        } else {
            load
        }
}

/**
 * What a set in [unit] loads from: the active gym of that unit. An exercise's own bar, [exerciseBarKg], wins over
 * the gym's; in pounds it becomes the gym's bar nearest to it.
 */
internal fun plateKit(
    unit: String,
    exerciseBarKg: Double?,
    preferences: StrengthPreferences,
): PlateKit = gymKit(preferences.gymList().activeGym(unit), exerciseBarKg)

internal fun gymKit(
    gym: Gym,
    exerciseBarKg: Double? = null,
): PlateKit {
    val bar =
        when {
            exerciseBarKg == null -> gym.bar
            gym.unit == "lb" -> nearestBar(gym.bars, exerciseBarKg / KG_PER_LB) ?: gym.bar
            else -> exerciseBarKg
        }
    return PlateKit(gym.unit, bar, gym.plates, if (gym.collarOn) gym.collar else 0.0)
}

/** A weight already in [unit] with the unit after it, such as "2.5 kg". */
internal fun weightWith(
    weight: Double,
    unit: String,
): String = "${weightText(weight)} $unit"

/** A weight in kilos written in [unit], "kg" or "lb". */
internal fun weightIn(
    kg: Double,
    unit: String,
): String = if (unit == "lb") "${weightText(kg / KG_PER_LB)} lb" else "${weightText(kg)} kg"

/**
 * The unit new sets start in: that of the workout's last set with a weight, so a workout in a pound gym stays in
 * pounds, else [fallback], the lifter's own units.
 */
internal fun workoutUnit(
    workout: StrengthWorkout,
    fallback: String,
): String =
    workout.blocks
        .sortedBy { it.position }
        .flatMap { block -> block.sets.sortedBy { it.position } }
        .lastOrNull { it.weightKg != null }
        ?.enteredUnit ?: fallback

/** The one unit all of [units] share, or null when they differ or there are none. */
internal fun sharedUnit(units: List<String>): String? = units.distinct().singleOrNull()

internal fun loadPlates(
    target: Double,
    bar: Double,
    plates: List<PlateStock>,
    collar: Double = 0.0,
): PlateLoad {
    val fixed = grams(bar) + 2 * grams(collar)
    var remaining = ((grams(target) - fixed) / 2).coerceAtLeast(0)
    val side =
        plates.sortedByDescending { it.weightKg }.mapNotNull { plate ->
            val weight = grams(plate.weightKg)
            if (weight <= 0) return@mapNotNull null
            val count = minOf(plate.count / 2, remaining / weight)
            if (count <= 0) return@mapNotNull null
            remaining -= count * weight
            plate.copy(count = count)
        }
    val total = fixed + 2 * side.sumOf { grams(it.weightKg) * it.count }
    return PlateLoad(side, total / 1000.0, (grams(target) - total).coerceAtLeast(0) / 1000.0)
}

internal fun estimatedMax(
    weight: Double,
    reps: Int,
    formula: String,
): Double? {
    if (reps !in 1..12 || weight <= 0) return null
    val estimate =
        when {
            reps == 1 -> return weight
            formula == "brzycki" -> weight * 36 / (37 - reps)
            else -> weight * (1 + reps / 30.0)
        }
    return (estimate * 100).roundToInt() / 100.0
}

/** Sets that are records, and open sets that would be one with their values or targets. */
internal data class LocalRecords(
    val done: Set<String> = emptySet(),
    val pending: Set<String> = emptySet(),
)

/**
 * Records as the server finds them: done sets in order against the history and the done sets before them.
 * With no history the first set is a record, as in StrengthLog. An open set that would be a record is
 * pending when its values, or else its targets, beat the history, every done set and the open sets above
 * it, so four planned sets of 40 × 5 on a new lift show PR on the first one only.
 */
internal fun localRecords(document: StrengthDocument): LocalRecords {
    val formula = document.context.preferences.e1rmFormula
    val history =
        document.context.bests
            .associateBy { it.exerciseId }
            .toMutableMap()
    val done = mutableSetOf<String>()
    val pending = mutableSetOf<String>()
    for (block in document.workout.blocks) {
        var best = history[block.exerciseId] ?: StrengthBests(block.exerciseId)
        val (finished, open) = block.sets.partition { it.completedAt != null }
        for (set in finished) {
            if (isRecord(best, set, formula)) done.add(set.id)
            best = withSet(best, set, formula)
        }
        history[block.exerciseId] = best
        for (set in open) {
            if (isRecord(best, set, formula)) pending.add(set.id)
            best = withSet(best, set, formula)
        }
    }
    return LocalRecords(done, pending)
}

/** The weight and reps a set counts with for records, or null when it does not count. */
private fun recordLift(set: StrengthSet): Pair<Double, Int>? {
    val weight = set.weightKg ?: set.targetWeightKg ?: return null
    val reps = set.reps ?: set.targetReps ?: return null
    return if (set.kind != "working" || set.failed || weight <= 0 || reps <= 0) null else weight to reps
}

private fun isRecord(
    best: StrengthBests,
    set: StrengthSet,
    formula: String,
): Boolean {
    val (weight, reps) = recordLift(set) ?: return false
    val e1rm = estimatedMax(weight, reps, formula)
    val heaviest = best.heaviestKg
    val previousReps = best.repsByWeight.filter { grams(it.weightKg) >= grams(weight) }.maxOfOrNull { it.reps }
    return (e1rm != null && (best.e1rm == null || e1rm > best.e1rm)) ||
        heaviest == null ||
        grams(weight) > grams(heaviest) ||
        (previousReps != null && reps > previousReps)
}

private fun withSet(
    best: StrengthBests,
    set: StrengthSet,
    formula: String,
): StrengthBests {
    val (weight, reps) = recordLift(set) ?: return best
    return best.copy(
        e1rm = listOfNotNull(best.e1rm, estimatedMax(weight, reps, formula)).maxOrNull(),
        heaviestKg = maxOf(best.heaviestKg ?: 0.0, weight),
        repsByWeight = best.repsByWeight + RepsAtWeight(weight, reps),
    )
}

internal fun workoutSeconds(
    workout: StrengthWorkout,
    now: Instant,
): Long =
    (
        Duration.between(Instant.parse(workout.startedAt), workout.pausedAt?.let(Instant::parse) ?: now).seconds -
            workout.pausedSeconds
    ).coerceAtLeast(0)

internal fun clock(seconds: Long): String {
    val safe = seconds.coerceAtLeast(0)
    val minutes = safe / 60
    return if (minutes >= 60) {
        String.format(Locale.ROOT, "%d:%02d:%02d", minutes / 60, minutes % 60, safe % 60)
    } else {
        String.format(Locale.ROOT, "%02d:%02d", minutes, safe % 60)
    }
}

internal fun weightText(weight: Double?): String =
    weight
        ?.let {
            String.format(Locale.ROOT, "%.2f", it).trimEnd('0').trimEnd('.')
        }.orEmpty()

private fun grams(kg: Double) = (kg * 1000).roundToInt()
