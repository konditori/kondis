package app.kondis.model

import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.LocalDateTime
import java.time.YearMonth
import java.time.ZoneId
import java.time.ZoneOffset

/** One row of `GET people/{id}/activities/totals`: a local month and sport. */
@Serializable
data class ActivityMonthTotal(
    val month: String,
    val sport: String,
    val count: Int,
    val distance: Double,
    val movingTime: Long,
    val volumeKg: Double,
)

@Serializable
data class ActivityTotals(
    val months: List<ActivityMonthTotal> = emptyList(),
)

/** A best effort on the profile's records row: seconds for a time, meters for a distance. */
@Serializable
data class ProfileRecord(
    val activityId: String,
    val activityName: String? = null,
    val startedAt: String,
    val value: Double,
)

@Serializable
data class ProfileExercise(
    val id: String,
    val name: String,
)

@Serializable
data class ProfileLiftMark(
    val value: Double,
    val weightKg: Double,
    val reps: Int,
    val workoutId: String,
    val achievedAt: String,
)

@Serializable
data class ProfileLift(
    val exercise: ProfileExercise,
    val e1rm: ProfileLiftMark? = null,
    val heaviest: ProfileLiftMark? = null,
    val lastTrainedAt: String? = null,
)

@Serializable
data class ProfileRecords(
    val run5k: ProfileRecord? = null,
    val longestRide: ProfileRecord? = null,
    val lifts: List<ProfileLift> = emptyList(),
) {
    /** The lifts the records row shows: the two with the best e1RM. */
    val topLifts: List<ProfileLift> get() = lifts.filter { it.e1rm != null }.take(2)

    val isEmpty: Boolean get() = run5k == null && longestRide == null && topLifts.isEmpty()
}

/** A month's totals across sports, for the log's month header. */
data class MonthTotals(
    val count: Int,
    val distance: Double,
    val movingTime: Long,
    val volumeKg: Double,
)

/** Sums the totals endpoint's rows (one per month and sport) into one per month. */
fun ActivityTotals.byMonth(): Map<YearMonth, MonthTotals> =
    months
        .mapNotNull { row -> runCatching { YearMonth.parse(row.month) }.getOrNull()?.let { it to row } }
        .groupBy({ it.first }, { it.second })
        .mapValues { (_, rows) ->
            MonthTotals(
                count = rows.sumOf { it.count },
                distance = rows.sumOf { it.distance },
                movingTime = rows.sumOf { it.movingTime },
                volumeKg = rows.sumOf { it.volumeKg },
            )
        }

/**
 * When the activity started on the athlete's own clock: its start shifted by the offset it was saved with, or
 * in [fallbackZone] when it has none. A run on the evening of 31 March is March, though it was April in UTC.
 */
fun Activity.localStart(fallbackZone: ZoneId = ZoneId.systemDefault()): LocalDateTime? {
    val instant = runCatching { Instant.parse(startedAt) }.getOrNull() ?: return null
    val offset = timezoneOffsetMinutes
    return if (offset != null) {
        instant.atOffset(ZoneOffset.ofTotalSeconds(offset * 60)).toLocalDateTime()
    } else {
        instant.atZone(fallbackZone).toLocalDateTime()
    }
}

/** A month of the log with its activities in the order they were loaded, newest first. */
data class LogMonth(
    val month: YearMonth,
    val activities: List<Activity>,
)

/** Groups activities by their local month. Months keep the order they first appear in, so newest first. */
fun groupByLocalMonth(
    activities: List<Activity>,
    fallbackZone: ZoneId = ZoneId.systemDefault(),
): List<LogMonth> {
    val months = LinkedHashMap<YearMonth, MutableList<Activity>>()
    activities.forEach { activity ->
        val start = activity.localStart(fallbackZone) ?: return@forEach
        months.getOrPut(YearMonth.from(start)) { mutableListOf() }.add(activity)
    }
    return months.map { (month, list) -> LogMonth(month, list) }
}
