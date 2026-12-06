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

internal fun localRecords(document: StrengthDocument): Set<String> {
    val bests =
        document.context.bests
            .associateBy { it.exerciseId }
            .toMutableMap()
    val records = mutableSetOf<String>()
    for (block in document.workout.blocks) {
        var best = bests[block.exerciseId] ?: StrengthBests(block.exerciseId)
        for (set in block.sets) {
            val weight = set.weightKg ?: continue
            val reps = set.reps ?: continue
            if (set.completedAt == null || set.kind != "working" || set.failed || weight <= 0 || reps <= 0) continue
            val e1rm = estimatedMax(weight, reps, document.context.preferences.e1rmFormula)
            val previousReps = best.repsByWeight.filter { grams(it.weightKg) >= grams(weight) }.maxOfOrNull { it.reps }
            val heaviest = best.heaviestKg
            if (heaviest != null &&
                (
                    grams(weight) > grams(heaviest) || (e1rm != null && e1rm > (best.e1rm ?: 0.0)) ||
                        (previousReps != null && reps > previousReps)
                )
            ) {
                records.add(set.id)
            }
            best =
                best.copy(
                    e1rm = listOfNotNull(best.e1rm, e1rm).maxOrNull(),
                    heaviestKg = maxOf(heaviest ?: 0.0, weight),
                    repsByWeight = best.repsByWeight + RepsAtWeight(weight, reps),
                )
        }
        bests[block.exerciseId] = best
    }
    return records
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
