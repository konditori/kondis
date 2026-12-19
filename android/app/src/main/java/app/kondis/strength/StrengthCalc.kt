package app.kondis.strength

import kotlinx.serialization.Serializable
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

/** An estimated max in [unit], rounded to a whole kilo or pound: a decimal would claim more than it knows. */
internal fun estimateIn(
    kg: Double,
    unit: String,
): String = "${(if (unit == "lb") kg / KG_PER_LB else kg).roundToInt()} $unit"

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

/** A step of a warm-up scheme: a share of the working weight, 0 for the empty bar, and its reps. */
@Serializable
data class WarmupStep(
    val percent: Double,
    val reps: Int,
)

internal val DEFAULT_WARMUP_SCHEME =
    listOf(WarmupStep(0.0, 10), WarmupStep(40.0, 5), WarmupStep(60.0, 3), WarmupStep(75.0, 2), WarmupStep(85.0, 1))

/** A warm-up set: its weight, in the unit the working weight was given in, and its reps. */
internal data class WarmupSet(
    val weight: Double,
    val reps: Int,
)

/**
 * Warm-up sets toward a working weight, as the server's `generateWarmups`. A step at 0% is the empty bar. Weights
 * round down to what the smallest plate pair can load, and steps that land on the bar or at the working weight are
 * dropped. Works in any one unit. For a lift without a bar, pass 0 as the bar and half the weight step as the plate.
 */
internal fun generateWarmups(
    working: Double,
    bar: Double,
    smallestPlate: Double,
    scheme: List<WarmupStep> = DEFAULT_WARMUP_SCHEME,
): List<WarmupSet> {
    val step = 2 * grams(smallestPlate)
    val barGrams = grams(bar)
    val workingGrams = grams(working)
    if (workingGrams <= barGrams || step <= 0) return emptyList()
    val sets = mutableListOf<WarmupSet>()
    var previous = -1
    for ((percent, reps) in scheme) {
        var weight =
            if (percent == 0.0) {
                barGrams
            } else {
                barGrams + Math.floorDiv(Math.round(workingGrams * percent / 100).toInt() - barGrams, step) * step
            }
        if (percent != 0.0 && weight <= barGrams) continue
        weight = maxOf(weight, barGrams)
        // With no bar (dumbbells, a machine) a step at 0% would be an empty set.
        if (weight <= 0 || weight >= workingGrams || weight <= previous) continue
        sets.add(WarmupSet(weight / 1000.0, reps))
        previous = weight
    }
    return sets
}

/**
 * Reps the lifter had left in a set: RIR as logged, or 10 minus the RPE. Null when neither is logged, or when it is
 * more than 4, too far from failure for an estimate to mean anything.
 */
internal fun repsInReserve(
    rpe: Double?,
    rir: Int?,
): Double? {
    val reserve = rir?.toDouble() ?: rpe?.let { 10 - it } ?: return null
    return reserve.takeIf { it in 0.0..4.0 }
}

/**
 * The one-rep max a set suggests once the reps the lifter had left are counted, as an RPE chart reads it: 100 kg × 5
 * at RPE 8 is taken as 7 reps to failure. Null without an effort, or past 12 reps. Records never use it.
 */
internal fun estimateWithEffort(
    weight: Double,
    reps: Int,
    rpe: Double?,
    rir: Int?,
    formula: String,
): Double? {
    val reserve = repsInReserve(rpe, rir) ?: return null
    if (weight <= 0 || reps < 1) return null
    val toFailure = reps + reserve
    if (toFailure > 12) return null
    if (toFailure == 1.0) return weight
    val estimate = if (formula == "brzycki") weight * 36 / (37 - toFailure) else weight * (1 + toFailure / 30)
    return (estimate * 100).roundToInt() / 100.0
}

/**
 * How one set compares with the lifter's history, for the numbers shown while logging it. [bestE1rm] and [bestReps]
 * come from before this workout; [bestReps] is the most reps done at the set's weight or heavier.
 */
internal data class SetStats(
    val e1rm: Double?,
    val effortE1rm: Double?,
    val bestE1rm: Double?,
    val percentOfBest: Int?,
    val bestReps: Int?,
)

internal fun setStats(
    history: StrengthBests,
    weight: Double?,
    reps: Int?,
    rpe: Double?,
    rir: Int?,
    formula: String,
): SetStats? {
    if (weight == null || weight <= 0 || reps == null || reps < 1) return null
    val e1rm = estimatedMax(weight, reps, formula)
    val best = history.e1rm
    return SetStats(
        e1rm = e1rm,
        effortE1rm = estimateWithEffort(weight, reps, rpe, rir, formula),
        bestE1rm = best,
        percentOfBest = if (e1rm == null || best == null) null else (e1rm / best * 100).roundToInt(),
        bestReps = history.repsByWeight.filter { grams(it.weightKg) >= grams(weight) }.maxOfOrNull { it.reps },
    )
}

/**
 * The warm-ups the "Warm up to" action would put in [block]: steps toward its first working set with a weight, in
 * that set's unit. Warm-ups already done stay, and steps no heavier than them are left out; [remove] holds the open
 * warm-ups the new ones replace. Null when the exercise is not weight and reps, or nothing would be added.
 */
internal data class WarmupPlan(
    /** The working weight, in [unit]. */
    val working: Double,
    val unit: String,
    val remove: List<String>,
    val add: List<StrengthSet>,
)

internal fun planWarmups(
    block: StrengthBlock,
    exercise: StrengthExercise?,
    preferences: StrengthPreferences,
    newId: () -> String = ::strengthId,
): WarmupPlan? {
    if (exercise?.measure != "weight_reps") return null
    val sets = block.sets.sortedBy { it.position }
    val first =
        sets.firstOrNull { it.kind == "working" && (it.weightKg ?: it.targetWeightKg ?: 0.0) > 0 } ?: return null
    val unit = first.enteredUnit
    val pounds = unit == "lb"
    val toUnit = { kg: Double -> if (pounds) kg / KG_PER_LB else kg }
    val working = toUnit(first.weightKg ?: first.targetWeightKg ?: return null)
    val (bar, smallestPlate) =
        if (exercise.equipment == "barbell") {
            val kit = plateKit(unit, exercise.preference?.barKg, preferences)
            val lightest =
                kit.plates
                    .filter { it.weight > 0 && (it.count ?: Int.MAX_VALUE) >= 2 }
                    .minOfOrNull { it.weight }
            kit.bar to (lightest ?: if (pounds) 2.5 else 1.25)
        } else {
            val increment = exercise.preference?.incrementKg?.let(toUnit) ?: if (pounds) 5.0 else 2.5
            0.0 to increment / 2
        }
    val scheme = exercise.preference?.warmupScheme?.takeIf { it.isNotEmpty() } ?: DEFAULT_WARMUP_SCHEME
    val done = sets.filter { it.kind == "warmup" && it.completedAt != null }
    val heaviestDone = done.mapNotNull { it.weightKg }.maxOrNull()?.let(toUnit)
    val steps =
        generateWarmups(working, bar, smallestPlate, scheme).filter {
            heaviestDone == null || grams(it.weight) > grams(heaviestDone)
        }
    if (steps.isEmpty()) return null
    val upper = sets.first { it.kind != "warmup" }.position
    val lower = done.maxOfOrNull { it.position }?.takeIf { it < upper } ?: (upper - 1)
    val add =
        steps.mapIndexed { index, step ->
            StrengthSet(
                newId(),
                lower + (upper - lower) * (index + 1) / (steps.size + 1),
                "warmup",
                weightKg = if (pounds) step.weight * KG_PER_LB else step.weight,
                enteredUnit = unit,
                reps = step.reps,
            )
        }
    val remove = sets.filter { it.kind == "warmup" && it.completedAt == null }.map { it.id }
    return WarmupPlan(working, unit, remove, add)
}

/**
 * The scale a set's effort reads on: its own, else the one other sets of the exercise use, else the exercise's own
 * setting, else RPE.
 */
internal fun effortScale(
    set: StrengthSet,
    block: StrengthBlock,
    exercise: StrengthExercise?,
): String =
    when {
        set.rir != null -> "rir"
        set.rpe != null -> "rpe"
        block.sets.any { it.rir != null } -> "rir"
        block.sets.any { it.rpe != null } -> "rpe"
        exercise?.preference?.effort == "rir" -> "rir"
        else -> "rpe"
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
