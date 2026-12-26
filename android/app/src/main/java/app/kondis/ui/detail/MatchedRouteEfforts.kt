package app.kondis.ui.detail

import app.kondis.model.Activity
import app.kondis.model.MatchedRouteHistory
import app.kondis.model.UnitSystem
import java.time.Instant
import java.time.ZoneId

/** One activity on a matched route, ranked by how fast it went. */
internal data class RouteEffort(
    val activity: Activity,
    val at: Instant,
    val year: Int,
    /** Average speed in metres per second, or null when the activity has none. */
    val speed: Double?,
    /** 1 for the fastest on the route, 2 for the next, and so on; 0 without a speed. */
    val overallRank: Int,
    /** The same, counted within its year. */
    val yearRank: Int,
)

/** The activities on a matched route, ranked as best efforts are, and which of them it was opened from. */
internal data class MatchedRouteEfforts(
    val cycling: Boolean,
    val sourceActivityId: String?,
    /** Every activity with a start time, oldest first. */
    val efforts: List<RouteEffort>,
) {
    /** The efforts with a speed, oldest first: what the chart plots. */
    val charted: List<RouteEffort> = efforts.filter { it.speed != null }

    /** The fastest three, fastest first. */
    val podium: List<RouteEffort> = charted.filter { it.overallRank in 1..3 }.sortedBy { it.overallRank }

    /**
     * The route's average, as a speed in metres per second: the mean speed of a ride, and for a run the speed of
     * its mean pace, so the average reads as the paces it sums up.
     */
    val averageSpeed: Double? =
        charted.mapNotNull { it.speed }.takeIf { it.isNotEmpty() }?.let { speeds ->
            if (cycling) speeds.average() else 1 / speeds.map { 1 / it }.average()
        }

    companion object {
        fun of(
            history: MatchedRouteHistory?,
            zone: ZoneId = ZoneId.systemDefault(),
        ): MatchedRouteEfforts {
            val activities = history?.activities.orEmpty().distinctBy { it.id }
            val source = activities.firstOrNull { it.id == history?.sourceActivityId } ?: activities.firstOrNull()
            val dated =
                activities
                    .mapNotNull { activity ->
                        runCatching { activity to Instant.parse(activity.startedAt) }.getOrNull()
                    }.sortedBy { it.second }
            val speeds = dated.map { (activity, _) -> activity.metrics?.avgSpeed?.takeIf { it > 0 } }
            val years = dated.map { (_, at) -> at.atZone(zone).year }
            val overall = ranks(speeds.indices.toList(), speeds)
            val yearly = mutableMapOf<Int, Int>()
            years.indices
                .groupBy { years[it] }
                .values
                .forEach { yearlyRanks -> yearly += ranks(yearlyRanks, speeds) }
            return MatchedRouteEfforts(
                cycling = source?.let { isCyclingSport(it.sport) } == true,
                sourceActivityId = source?.id,
                efforts =
                    dated.mapIndexed { index, (activity, at) ->
                        RouteEffort(
                            activity = activity,
                            at = at,
                            year = years[index],
                            speed = speeds[index],
                            overallRank = overall[index] ?: 0,
                            yearRank = yearly[index] ?: 0,
                        )
                    },
            )
        }

        /** Places 1, 2, 3… among [indices] by speed, fastest first; the earlier of a tie ranks first. */
        private fun ranks(
            indices: List<Int>,
            speeds: List<Double?>,
        ): Map<Int, Int> =
            indices
                .filter { speeds[it] != null }
                .sortedWith(compareByDescending<Int> { speeds[it] }.thenBy { it })
                .withIndex()
                .associate { (place, index) -> index to place + 1 }
    }
}

/**
 * A speed as the chart plots it, in the units it is read in: a ride's speed in km/h or mph, and a run's pace in
 * seconds per kilometre or mile, so the value axis steps in round numbers of what is shown.
 */
internal fun routeChartValue(
    speed: Double,
    cycling: Boolean,
    units: UnitSystem,
): Double =
    when {
        cycling && units == UnitSystem.Metric -> speed * 3.6
        cycling -> speed * MPH_PER_METRE_PER_SECOND
        units == UnitSystem.Metric -> 1_000 / speed
        else -> METRES_PER_MILE / speed
    }

/** The speed in metres per second that [routeChartValue] gave [value] for. */
internal fun routeSpeed(
    value: Double,
    cycling: Boolean,
    units: UnitSystem,
): Double =
    when {
        value <= 0 -> 0.0
        cycling && units == UnitSystem.Metric -> value / 3.6
        cycling -> value / MPH_PER_METRE_PER_SECOND
        units == UnitSystem.Metric -> 1_000 / value
        else -> METRES_PER_MILE / value
    }

internal fun isCyclingSport(sport: String) = sport.contains("ride") || sport.contains("bike")

private const val MPH_PER_METRE_PER_SECOND = 2.236936
private const val METRES_PER_MILE = 1_609.344
