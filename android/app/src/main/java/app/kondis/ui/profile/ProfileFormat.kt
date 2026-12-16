package app.kondis.ui.profile

import app.kondis.strength.KG_PER_LB
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToLong

/** A long stretch of time in hours and minutes, such as "9 h 40 min" or "35 min". */
fun formatHoursMinutes(seconds: Long): String {
    val minutes = (seconds.coerceAtLeast(0) + 30) / 60
    val hours = minutes / 60
    return if (hours > 0) "$hours h ${minutes % 60} min" else "$minutes min"
}

/** A strength volume in whole kilos or pounds, such as "8 438 kg", with the locale's grouping. */
fun formatVolume(
    kg: Double,
    unit: String,
    locale: Locale = Locale.getDefault(),
): String {
    val value = (if (unit == "lb") kg / KG_PER_LB else kg).roundToLong()
    return "${String.format(locale, "%,d", value)} $unit"
}

/** "December 2026", with the month capitalised in languages that write it in lower case. */
fun formatMonth(
    month: YearMonth,
    locale: Locale = Locale.getDefault(),
): String =
    DateTimeFormatter
        .ofPattern("LLLL yyyy", locale)
        .format(month)
        .replaceFirstChar { it.titlecase(locale) }
