package app.kondis.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.kondis.model.Activity
import app.kondis.model.BestEffortSummary
import app.kondis.ui.detail.ordinal
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis

@Composable
fun MedalIcon(
    tint: Color,
    modifier: Modifier = Modifier,
    contentDescription: String? = null,
) {
    Canvas(
        modifier =
            modifier.then(contentDescription?.let { Modifier.semantics { this.contentDescription = it } } ?: Modifier),
    ) {
        val scale = minOf(size.width / 24f, size.height / 24f)
        val offsetX = (size.width - 24f * scale) / 2f
        val offsetY = (size.height - 24f * scale) / 2f
        val stroke = Stroke(width = 1.9f, cap = StrokeCap.Round, join = StrokeJoin.Round)
        withTransform({
            translate(offsetX, offsetY)
            scale(scale, scale, pivot = Offset.Zero)
        }) {
            val ribbon =
                Path().apply {
                    moveTo(7.21f, 15f)
                    lineTo(2.66f, 7.14f)
                    quadraticTo(2f, 6f, 4.3f, 4f)
                    lineTo(19.7f, 4f)
                    quadraticTo(22f, 6f, 21.34f, 7.14f)
                    lineTo(16.79f, 15f)
                }
            drawPath(ribbon, tint, style = stroke)
            drawLine(tint, Offset(11f, 12f), Offset(5.12f, 2.2f), strokeWidth = stroke.width, cap = stroke.cap)
            drawLine(tint, Offset(13f, 12f), Offset(18.88f, 2.2f), strokeWidth = stroke.width, cap = stroke.cap)
            drawCircle(tint, radius = 6f, center = Offset(12f, 16f), style = stroke)
            drawLine(tint, Offset(12f, 18f), Offset(12f, 14f), strokeWidth = stroke.width, cap = stroke.cap)
            val notch =
                Path().apply {
                    moveTo(9.5f, 16f)
                    lineTo(12f, 14f)
                    lineTo(14.5f, 16f)
                }
            drawPath(notch, tint, style = stroke)
        }
    }
}

@Composable
internal fun AchievementBadge(
    effort: BestEffortSummary,
    year: Int,
) {
    Box(modifier = Modifier.size(width = 22.dp, height = 24.dp), contentAlignment = Alignment.Center) {
        MedalIcon(
            tint = achievementColor(achievementRank(effort)),
            contentDescription =
                tr(
                    "achievement_badge_description",
                    bestEffortLabel(effort.type),
                    rankText(effort.overallRank, effort.yearRank, year),
                ),
            modifier = Modifier.size(24.dp),
        )
    }
}

@Composable
internal fun AchievementMedal(
    rank: Int,
    showRank: Boolean,
) {
    Box(contentAlignment = Alignment.Center) {
        MedalIcon(tint = achievementColor(rank), modifier = Modifier.size(width = 34.dp, height = 38.dp))
        if (showRank) {
            Text(
                if (rank ==
                    1
                ) {
                    "PR"
                } else {
                    rank.toString()
                },
                style = MaterialTheme.typography.labelSmall,
                color = achievementColor(rank),
                fontWeight = FontWeight.Bold,
            )
        }
    }
}

internal fun achievementRank(effort: BestEffortSummary): Int =
    if (effort.overallRank in
        1..3
    ) {
        effort.overallRank
    } else {
        effort.yearRank
    }

internal fun distinctAchievementEfforts(efforts: List<BestEffortSummary>): List<BestEffortSummary> =
    efforts.sortedBy(::achievementRank).distinctBy(::achievementRank).take(3)

internal fun shouldShowAchievementCount(
    count: Int,
    efforts: List<BestEffortSummary>,
): Boolean {
    if (count <= 1) return false
    val ranks = distinctAchievementEfforts(efforts).mapTo(mutableSetOf(), ::achievementRank)
    if (count == 2 && ranks.containsAll(listOf(2, 3))) return false
    if (count == 3 && ranks.containsAll(listOf(1, 2, 3))) return false
    return true
}

internal fun Activity.personalRecord(): BestEffortSummary? =
    topBestEfforts
        ?.filter { it.overallRank in 1..3 }
        ?.let { records ->
            val powerRecords = records.filter { it.type.startsWith("power_") }
            (if (powerRecords.isNotEmpty()) powerRecords else records).maxWithOrNull(
                compareBy<BestEffortSummary> { powerDuration(it.type) }
                    .thenBy { bestEffortDistance(it.type) }
                    .thenByDescending { it.overallRank },
            )
        }

/** The sentence of the record banner, as on the web. [own] is whether the viewer set the record. */
@Composable
internal fun achievementText(
    effort: BestEffortSummary,
    own: Boolean,
): String {
    val owner = tr(if (own) "achievement_owner_you" else "achievement_owner_athlete")
    val rank = if (effort.overallRank == 1) "" else "${ordinal(effort.overallRank)} "
    val type = effort.type
    val text =
        when {
            type == "longest_ride" -> tr("achievement_longest_ride", owner, rank)
            type == "biggest_climb" -> tr("achievement_biggest_climb", owner, rank)
            type.startsWith("power_") -> tr("achievement_highest_power", owner, rank, powerDurationLabel(type))
            type == "elevation_gain" -> tr("achievement_best", owner, rank, bestEffortLabel(type))
            else -> tr("achievement_fastest", owner, rank, bestEffortLabel(type))
        }
    return "$text!"
}

private val labelledBestEffortTypes =
    setOf(
        "400m",
        "1k",
        "half_mile",
        "1_mile",
        "2_miles",
        "5k",
        "10k",
        "15k",
        "10_miles",
        "20k",
        "half_marathon",
        "30k",
        "marathon",
        "50k",
        "longest_ride",
        "biggest_climb",
        "elevation_gain",
        "5_miles",
        "40k",
        "80k",
        "50_miles",
        "90k",
        "100k",
        "100_miles",
        "180k",
        "power_5s",
        "power_15s",
        "power_30s",
        "power_1m",
        "power_2m",
        "power_3m",
        "power_5m",
        "power_8m",
        "power_10m",
        "power_15m",
        "power_20m",
        "power_30m",
        "power_45m",
        "power_1h",
        "power_2h",
    )

/** The translated name of a best effort type, or the type itself when it has no translation. */
@Composable
fun bestEffortLabel(type: String): String = if (type in labelledBestEffortTypes) tr("effort_$type") else type

private fun bestEffortDistance(type: String): Double =
    mapOf(
        "400m" to 400.0,
        "1k" to 1_000.0,
        "half_mile" to 804.672,
        "1_mile" to 1_609.344,
        "2_miles" to 3_218.688,
        "5k" to 5_000.0,
        "5_miles" to 8_046.72,
        "10k" to 10_000.0,
        "15k" to 15_000.0,
        "10_miles" to 16_093.44,
        "20k" to 20_000.0,
        "half_marathon" to 21_097.5,
        "30k" to 30_000.0,
        "40k" to 40_000.0,
        "marathon" to 42_195.0,
        "50k" to 50_000.0,
        "80k" to 80_000.0,
        "50_miles" to 80_467.2,
        "90k" to 90_000.0,
        "100k" to 100_000.0,
        "100_miles" to 160_934.4,
        "180k" to 180_000.0,
        "longest_ride" to Double.POSITIVE_INFINITY,
    )[type] ?: 0.0

private fun powerDuration(type: String): Int =
    Regex("^power_(\\d+)(s|m|h)$").matchEntire(type)?.let {
        it.groupValues[1].toInt() *
            when (it.groupValues[2]) {
                "h" -> 3600
                "m" -> 60
                else -> 1
            }
    } ?: 0

@Composable
private fun powerDurationLabel(type: String): String =
    Regex("^power_(\\d+)(s|m|h)$").matchEntire(type)?.let {
        val key =
            when (it.groupValues[2]) {
                "h" -> "power_duration_hours"
                "m" -> "power_duration_minutes"
                else -> "power_duration_seconds"
            }
        tr(key, it.groupValues[1])
    } ?: bestEffortLabel(type).removeSuffix(" power")

/** The place an effort in the top three took: of all time, or else within its [year]. */
@Composable
internal fun rankText(
    overallRank: Int,
    yearRank: Int,
    year: Int,
): String =
    when {
        overallRank == 1 -> tr("new_best_all_time")
        overallRank == 2 -> tr("new_second_best_all_time")
        overallRank == 3 -> tr("new_third_best_all_time")
        yearRank == 1 -> tr("new_best_year", year.toString())
        yearRank == 2 -> tr("new_second_best_year", year.toString())
        else -> tr("new_third_best_year", year.toString())
    }

@Composable
@ReadOnlyComposable
internal fun achievementColor(rank: Int): Color =
    when (rank) {
        2 -> Kondis.colors.medalSilver
        3 -> Kondis.colors.medalBronze
        else -> Kondis.colors.medalGold
    }
