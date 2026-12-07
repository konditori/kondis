package app.kondis.strength

import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlin.math.roundToInt

internal data class PlateLoad(
    val perSide: List<PlateStock>,
    val totalKg: Double,
    val shortKg: Double,
)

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

internal fun warmups(
    target: Double,
    bar: Double,
    smallestPlate: Double,
): List<Pair<Double, Int>> {
    val base = grams(bar)
    val working = grams(target)
    val step = grams(smallestPlate) * 2
    if (working <= base || step <= 0) return emptyList()
    return listOf(0 to 10, 40 to 5, 60 to 3, 75 to 2, 85 to 1)
        .mapNotNull { (percent, reps) ->
            val load =
                if (percent ==
                    0
                ) {
                    base
                } else {
                    base + Math.floorDiv((working * percent / 100.0).roundToInt() - base, step) * step
                }
            if (load >= working || (percent != 0 && load <= base)) null else load / 1000.0 to reps
        }.distinctBy { it.first }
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
