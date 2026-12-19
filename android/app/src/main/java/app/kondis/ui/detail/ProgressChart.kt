package app.kondis.ui.detail

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.kondis.ui.theme.Kondis
import java.time.Instant
import java.time.ZoneId
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt

/** One effort or session on a progress chart. */
internal data class ProgressPoint(
    val at: Instant,
    val value: Double,
    /** 1 to 3 for an all-time podium effort, drawn as a large medal dot. */
    val rank: Int? = null,
    /** 1 to 3 for one of its year's best three, drawn in that medal's colour. */
    val yearRank: Int? = null,
)

/**
 * The chart's sideways scroll and column layout, held by the screen so it can follow the chart or move it: which
 * effort is newest in view, and scrolling one into view.
 */
@Stable
internal class ProgressChartState {
    val scroll = ScrollState(0)
    internal var columnPx by mutableFloatStateOf(0f)
    internal var viewportPx by mutableFloatStateOf(0f)

    /**
     * The oldest effort the list beside the chart has reached, as Strava marks it: this one and every newer one are
     * drawn filled, older ones hollow. 0, the default, fills them all.
     */
    var reachedFrom by mutableIntStateOf(0)

    /** The oldest of [count] efforts in view, counting a column once its centre shows. */
    fun oldestInView(count: Int): Int = floor(scroll.value / columnPx + 0.5f).toInt().coerceIn(0, count - 1)

    /** The newest of [count] efforts in view, or null before the chart is laid out. */
    fun newestInView(count: Int): Int? {
        if (columnPx <= 0f || count == 0) return null
        return floor((scroll.value + viewportPx) / columnPx - 0.5f).toInt().coerceIn(0, count - 1)
    }

    /**
     * Where the chart is scrolled to, in efforts: k when effort k's column ends at the right edge, k + 0.5 when it
     * is half a column further on. Null before the chart is laid out.
     */
    fun position(): Float? = if (columnPx <= 0f) null else (scroll.value + viewportPx) / columnPx - 1f

    /** Scrolls to [position], as [position] counts it. */
    suspend fun scrollTo(position: Float) {
        if (columnPx <= 0f) return
        scroll.scrollTo(((position + 1f) * columnPx - viewportPx).roundToInt().coerceIn(0, scroll.maxValue))
    }
}

@Composable
internal fun rememberProgressChartState(vararg keys: Any?): ProgressChartState =
    remember(*keys) { ProgressChartState() }

/**
 * Progress as one column per effort, oldest on the left, like Strava's best effort analysis: every effort gets the
 * same room however far apart they fell, and a long history scrolls sideways under a fixed value axis, opening on
 * the latest. Better is always up, so a faster time sits higher. A smoothed trend runs through the dots, the
 * all-time best is gold, each year's best three are in their medal colours and each year is marked along the
 * bottom. Tap a column to read it. The points must be in date order. It opens on the latest, or with [opensOn]
 * read and scrolled into the middle of the view.
 */
@Composable
internal fun ProgressChart(
    points: List<ProgressPoint>,
    formatValue: (Double) -> String,
    formatTick: (Double) -> String,
    formatDate: (Instant) -> String,
    modifier: Modifier = Modifier,
    higherIsBetter: Boolean = true,
    durations: Boolean = false,
    state: ProgressChartState = rememberProgressChartState(),
    opensOn: Int? = null,
) {
    if (points.size < 2) return
    val opening = opensOn?.coerceIn(0, points.lastIndex)
    var selected by remember(points) { mutableIntStateOf(opening ?: points.lastIndex) }
    val best =
        if (higherIsBetter) {
            points.indices.maxBy { points[it].value }
        } else {
            points.indices.minBy {
                points[it]
                    .value
            }
        }
    val colors = Kondis.colors
    val medalColors = listOf(colors.medalGold, colors.medalSilver, colors.medalBronze)
    val measurer = rememberTextMeasurer()
    val tickStyle = MaterialTheme.typography.labelSmall.copy(color = colors.textMuted)
    val ticks =
        remember(points, durations) {
            niceTicks(points.minOf { it.value }, points.maxOf { it.value }, if (durations) DURATION_STEPS else null)
        }
    val tickLabels = ticks.map(formatTick)
    val trend = remember(points) { if (points.size >= TREND_FROM) smoothTrend(points.map { it.value }) else null }
    val zone = ZoneId.systemDefault()
    val years = remember(points) { points.map { it.at.atZone(zone).year } }
    val density = LocalDensity.current
    val axisWidth = with(density) { (tickLabels.maxOf { measurer.measure(it, tickStyle).size.width }).toDp() } + 8.dp
    val scroll = state.scroll
    var scrolledToEnd by remember(points) { mutableStateOf(false) }

    Column(modifier) {
        Row(verticalAlignment = Alignment.Bottom) {
            Text(formatValue(points[selected].value), style = MaterialTheme.typography.headlineSmall)
            Text(
                formatDate(points[selected].at),
                modifier = Modifier.padding(start = 10.dp, bottom = 3.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textMuted,
            )
        }
        Row(
            Modifier
                .padding(top = 12.dp)
                .fillMaxWidth()
                .semantics {
                    contentDescription = points.joinToString { "${formatDate(it.at)}: ${formatValue(it.value)}" }
                },
        ) {
            // The value axis stays put while the efforts scroll past it.
            Canvas(Modifier.width(axisWidth).height(PLOT_HEIGHT + YEAR_ROW)) {
                val plot = PlotY(this, ticks, higherIsBetter)
                ticks.forEachIndexed { index, tick ->
                    val label = measurer.measure(tickLabels[index], tickStyle)
                    drawText(label, topLeft = Offset(0f, plot.y(tick) - label.size.height / 2f))
                }
            }
            BoxWithConstraints(Modifier.weight(1f)) {
                // Wide enough to tap; when every effort fits, they spread over the whole width instead.
                val column = maxOf(MIN_COLUMN, maxWidth / points.size)
                val columnPx = with(density) { column.toPx() }
                val viewportPx = with(density) { maxWidth.toPx() }
                SideEffect {
                    state.columnPx = columnPx
                    state.viewportPx = viewportPx
                }
                LaunchedEffect(scroll.maxValue) {
                    if (!scrolledToEnd && scroll.maxValue > 0) {
                        scroll.scrollTo(
                            opening
                                ?.let { ((it + 0.5f) * columnPx - viewportPx / 2).roundToInt() }
                                ?.coerceIn(0, scroll.maxValue)
                                ?: scroll.maxValue,
                        )
                        scrolledToEnd = true
                    }
                }
                Column {
                    Canvas(
                        Modifier
                            .horizontalScroll(scroll)
                            .width(column * points.size)
                            .height(PLOT_HEIGHT + YEAR_ROW)
                            .pointerInput(points, columnPx) {
                                detectTapGestures { offset ->
                                    selected = (offset.x / columnPx).toInt().coerceIn(0, points.lastIndex)
                                }
                            },
                    ) {
                        val plot = PlotY(this, ticks, higherIsBetter)
                        val dot = 3.5.dp.toPx()

                        fun x(index: Int) = columnPx * (index + 0.5f)

                        ticks.forEach { tick ->
                            drawLine(
                                colors.border,
                                Offset(0f, plot.y(tick)),
                                Offset(size.width, plot.y(tick)),
                                1.dp.toPx(),
                            )
                        }
                        // A faint line for each effort, and a stronger one with the year where a new year starts.
                        points.indices.forEach { index ->
                            val newYear = index == 0 || years[index] != years[index - 1]
                            val lineX = x(index)
                            drawLine(
                                if (newYear) colors.border else colors.border.copy(alpha = 0.45f),
                                Offset(lineX, plot.top),
                                Offset(lineX, if (newYear) plot.bottom + YEAR_ROW.toPx() * 0.35f else plot.bottom),
                                1.dp.toPx(),
                            )
                        }
                        // The year in view stays pinned to the left edge until the next year's mark pushes it out,
                        // fading as it reaches the edge instead of being cut. A new year near the right edge has
                        // its label pulled in to fit, and a label pulled in so far that it would run into the one
                        // before it is left out.
                        val yearY = plot.bottom + YEAR_ROW.toPx()
                        val gap = 4.dp.toPx()
                        val spacing = 6.dp.toPx()
                        // Which years get a label is decided once for the whole chart, so scrolling never swaps
                        // one year's label for another's. Working back from the newest, a year whose label would
                        // run into the next labelled one is left out, so a short year gives way to the one after.
                        val labelled = mutableSetOf<Int>()
                        var nextStart = Float.MAX_VALUE
                        for (index in points.indices.reversed()) {
                            if (index > 0 && years[index] == years[index - 1]) continue
                            val labelX = x(index) + gap
                            if (labelX + measurer.measure(years[index].toString(), tickStyle).size.width + spacing >
                                nextStart
                            ) {
                                continue
                            }
                            labelled += index
                            nextStart = labelX
                        }
                        val viewLeft = scroll.value.toFloat()
                        val viewRight = viewLeft + viewportPx
                        // The year pinned is that of the last mark at or before the left edge. Marks sit at column
                        // centres, so a year whose mark is already in view gets its label beside the mark rather
                        // than pinned at the edge.
                        val leftmost = floor(viewLeft / columnPx - 0.5f).toInt().coerceIn(0, points.lastIndex)
                        val pinned = measurer.measure(years[leftmost].toString(), tickStyle)
                        val nextYear = (leftmost + 1..points.lastIndex).firstOrNull { years[it] != years[leftmost] }
                        val pinnedX =
                            minOf(
                                maxOf(viewLeft, x(0)) + gap,
                                nextYear?.let { x(it) - pinned.size.width - 2 * gap } ?: Float.MAX_VALUE,
                            )
                        val pinnedAlpha = ((pinnedX - viewLeft) / gap).coerceIn(0f, 1f)
                        val pinnedStart = years.indexOf(years[leftmost])
                        var labelEnd = -Float.MAX_VALUE
                        if (pinnedAlpha > 0f && pinnedStart in labelled) {
                            drawText(pinned, topLeft = Offset(pinnedX, yearY - pinned.size.height), alpha = pinnedAlpha)
                            labelEnd = pinnedX + pinned.size.width
                        }
                        (leftmost + 1..points.lastIndex).filter { it in labelled }.forEach { index ->
                            if (x(index) > viewRight) return@forEach
                            val label = measurer.measure(years[index].toString(), tickStyle)
                            val labelX = minOf(x(index) + gap, viewRight - label.size.width - gap)
                            if (labelX < labelEnd + spacing) return@forEach
                            drawText(label, topLeft = Offset(labelX, yearY - label.size.height))
                            labelEnd = labelX + label.size.width
                        }
                        drawLine(
                            colors.borderStrong,
                            Offset(x(selected), plot.top),
                            Offset(x(selected), plot.bottom),
                            1.5.dp.toPx(),
                        )

                        val line = Path()
                        val through = points.indices.map { Offset(x(it), plot.y(trend?.get(it) ?: points[it].value)) }
                        through.forEachIndexed { index, at ->
                            when {
                                index == 0 -> {
                                    line.moveTo(at.x, at.y)
                                }

                                trend == null -> {
                                    line.lineTo(at.x, at.y)
                                }

                                else -> {
                                    val previous = through[index - 1]
                                    line.quadraticTo(
                                        previous.x,
                                        previous.y,
                                        (previous.x + at.x) / 2,
                                        (previous.y + at.y) / 2,
                                    )
                                    if (index == through.lastIndex) line.lineTo(at.x, at.y)
                                }
                            }
                        }
                        drawPath(
                            line,
                            colors.accentText,
                            style = Stroke(width = 2.5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
                        )

                        // Dot size and colour give the rank; a dot is filled once the list has reached its effort and
                        // hollow until then.
                        val ring = 1.5.dp.toPx()

                        fun drawDot(
                            color: Color,
                            radius: Float,
                            at: Offset,
                            filled: Boolean,
                        ) {
                            drawCircle(colors.surface, radius + ring * 1.5f, at)
                            if (filled) {
                                drawCircle(color, radius, at)
                            } else {
                                drawCircle(color, radius - ring / 2, at, style = Stroke(ring))
                            }
                        }
                        points.forEachIndexed { index, point ->
                            if (index == best) return@forEachIndexed
                            val at = Offset(x(index), plot.y(point.value))
                            val filled = index >= state.reachedFrom
                            val podium = medalColors.getOrNull((point.rank ?: 0) - 1)
                            val yearMedal = medalColors.getOrNull((point.yearRank ?: 0) - 1)
                            when {
                                podium != null -> drawDot(podium, dot * 1.7f, at, filled)
                                yearMedal != null -> drawDot(yearMedal, dot * 1.1f, at, filled)
                                else -> drawDot(colors.textMuted, dot, at, filled)
                            }
                            if (index == selected) {
                                drawCircle(colors.text, dot * 2.4f, at, style = Stroke(1.5.dp.toPx()))
                            }
                        }
                        val bestAt = Offset(x(best), plot.y(points[best].value))
                        drawDot(colors.medalGold, dot * 2.1f, bestAt, best >= state.reachedFrom)
                        if (best == selected) drawCircle(colors.text, dot * 3f, bestAt, style = Stroke(1.5.dp.toPx()))
                    }
                    // The dates in view, as the efforts scroll.
                    val first = state.oldestInView(points.size)
                    val last = (state.newestInView(points.size) ?: points.lastIndex).coerceAtLeast(first)
                    Text(
                        "${formatDate(points[first].at)} – ${formatDate(points[last].at)}",
                        modifier = Modifier.padding(top = 6.dp),
                        style = tickStyle,
                    )
                }
            }
        }
    }
}

/** Where values sit vertically, shared by the fixed axis and the scrolling plot so their lines meet. */
private class PlotY(
    scope: DrawScope,
    private val ticks: List<Double>,
    private val higherIsBetter: Boolean,
) {
    val top = with(scope) { 8.dp.toPx() }
    val bottom = with(scope) { PLOT_HEIGHT.toPx() - 8.dp.toPx() }

    fun y(value: Double): Float {
        val low = ticks.first()
        val high = ticks.last()
        val ratio = (value - low) / (high - low)
        return (bottom - (bottom - top) * (if (higherIsBetter) ratio else 1 - ratio)).toFloat()
    }
}

/**
 * A trend through equally spaced values: each a Gaussian-weighted average of its neighbours, about two efforts to
 * either side, so one bad day bends the line without breaking it.
 */
internal fun smoothTrend(values: List<Double>): List<Double> =
    values.indices.map { index ->
        var weights = 0.0
        var sum = 0.0
        values.forEachIndexed { other, value ->
            val distance = (other - index) / TREND_SPREAD
            val weight = exp(-distance * distance / 2)
            weights += weight
            sum += weight * value
        }
        sum / weights
    }

/**
 * Three or four round values spanning [min] to [max], so the grid lines land on numbers a person would pick. Times
 * in seconds step by whole minutes and their halves and quarters, given as [steps], so a 5K axis reads 25:00, 30:00.
 */
internal fun niceTicks(
    min: Double,
    max: Double,
    steps: List<Double>? = null,
): List<Double> {
    val range = (max - min).takeIf { it > 0 } ?: maxOf(abs(max) * 0.1, 1.0)
    val rough = range / 3
    val magnitude = 10.0.pow(floor(log10(rough)))
    val step =
        steps?.firstOrNull { it >= rough }
            ?: (listOf(1.0, 2.0, 2.5, 5.0, 10.0).first { it * magnitude >= rough } * magnitude)
    val low = floor(min / step) * step
    val high = ceil(max / step) * step
    val count = ((high - low) / step).toInt().coerceAtLeast(1)
    return (0..count).map { low + it * step }
}

private val PLOT_HEIGHT: Dp = 176.dp
private val YEAR_ROW: Dp = 20.dp
private val MIN_COLUMN: Dp = 30.dp

/** From this many efforts on, a smoothed trend replaces the line joining them. */
private const val TREND_FROM = 5
private const val TREND_SPREAD = 1.6

private val DURATION_STEPS =
    listOf(1.0, 2.0, 5.0, 10.0, 15.0, 30.0, 60.0, 120.0, 300.0, 600.0, 900.0, 1800.0, 3600.0, 7200.0, 18000.0, 36000.0)
