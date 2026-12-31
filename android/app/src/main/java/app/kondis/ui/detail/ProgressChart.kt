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
import androidx.compose.runtime.CompositionLocalProvider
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
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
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
    val yearStarts = remember(years) { years.indices.filter { it == 0 || years[it] != years[it - 1] } }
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
                    contentDescription =
                        points
                            .takeLast(DESCRIBED_EFFORTS)
                            .joinToString { "${formatDate(it.at)}: ${formatValue(it.value)}" }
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
                val contentPx = with(density) { (column * points.size).roundToPx() }
                val viewportPx = with(density) { maxWidth.toPx() }
                val viewportWidth = constraints.maxWidth
                val yearLabels =
                    remember(points, columnPx, tickStyle, measurer) {
                        yearLabels(
                            yearStarts,
                            measure = { measurer.measure(years[it].toString(), tickStyle) },
                            x = { columnPx * (it + 0.5f) + with(density) { 4.dp.toPx() } },
                            spacing = with(density) { 6.dp.toPx() },
                        )
                    }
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
                    // Time runs left to right in every language, and the scroll is counted from the oldest effort.
                    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                        Canvas(
                            Modifier
                                .horizontalScroll(scroll)
                                .pointerInput(points, columnPx) {
                                    detectTapGestures { offset ->
                                        selected = (offset.x / columnPx).toInt().coerceIn(0, points.lastIndex)
                                    }
                                }.scrolledWindow(scroll, contentPx, viewportWidth)
                                .height(PLOT_HEIGHT + YEAR_ROW),
                        ) {
                            val plot = PlotY(this, ticks, higherIsBetter)
                            val dot = 3.5.dp.toPx()
                            val scrolled = scroll.value

                            fun x(index: Int) = columnPx * (index + 0.5f) - scrolled

                            // Only the efforts in view are drawn, and two more on either side for the line that
                            // runs on to them and for the dots that reach in.
                            val oldest = floor(scrolled / columnPx).toInt() - 2
                            val newest = floor((scrolled + viewportPx) / columnPx).toInt() + 2
                            val drawn = maxOf(0, oldest)..minOf(points.lastIndex, newest)

                            ticks.forEach { tick ->
                                drawLine(
                                    colors.border,
                                    Offset(0f, plot.y(tick)),
                                    Offset(size.width, plot.y(tick)),
                                    1.dp.toPx(),
                                )
                            }
                            // A faint line for each effort, and a stronger one with the year where a new year starts.
                            drawn.forEach { index ->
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
                            // The year pinned is that of the last mark at or before the left edge. Marks sit at column
                            // centres, so a year whose mark is already in view gets its label beside the mark rather
                            // than pinned at the edge.
                            val leftmost = floor(scrolled / columnPx - 0.5f).toInt().coerceIn(0, points.lastIndex)
                            val pinnedStart = yearStarts.last { it <= leftmost }
                            val nextStart = yearStarts.firstOrNull { it > leftmost }
                            var labelEnd = -Float.MAX_VALUE
                            yearLabels[pinnedStart]?.let { pinned ->
                                val pinnedX =
                                    minOf(
                                        maxOf(0f, x(0)) + gap,
                                        nextStart?.let { x(it) - pinned.size.width - 2 * gap } ?: Float.MAX_VALUE,
                                    )
                                val alpha = (pinnedX / gap).coerceIn(0f, 1f)
                                if (alpha <= 0f) return@let
                                drawText(pinned, topLeft = Offset(pinnedX, yearY - pinned.size.height), alpha = alpha)
                                labelEnd = pinnedX + pinned.size.width
                            }
                            yearStarts.filter { it > leftmost && x(it) <= viewportPx }.forEach { index ->
                                val label = yearLabels[index] ?: return@forEach
                                val labelX = minOf(x(index) + gap, viewportPx - label.size.width - gap)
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
                            val through = drawn.map { Offset(x(it), plot.y(trend?.get(it) ?: points[it].value)) }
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

                            // Dot size and colour give the rank; a dot is filled once the list has reached its
                            // effort and hollow until then.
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
                            drawn.forEach { index ->
                                if (index == best) return@forEach
                                val point = points[index]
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
                            if (best in drawn) {
                                val bestAt = Offset(x(best), plot.y(points[best].value))
                                drawDot(colors.medalGold, dot * 2.1f, bestAt, best >= state.reachedFrom)
                                if (best == selected) {
                                    drawCircle(colors.text, dot * 3f, bestAt, style = Stroke(1.5.dp.toPx()))
                                }
                            }
                        }
                    }
                    DatesInView(points, state, formatDate, tickStyle)
                }
            }
        }
    }
}

/** The dates in view, as the efforts scroll: a composable of its own, so scrolling recomposes nothing else. */
@Composable
private fun DatesInView(
    points: List<ProgressPoint>,
    state: ProgressChartState,
    formatDate: (Instant) -> String,
    style: TextStyle,
) {
    val first = state.oldestInView(points.size)
    val last = (state.newestInView(points.size) ?: points.lastIndex).coerceAtLeast(first)
    Text(
        "${formatDate(points[first].at)} – ${formatDate(points[last].at)}",
        modifier = Modifier.padding(top = 6.dp),
        style = style,
    )
}

/**
 * Inside a sideways scroller, takes up [contentWidth] but lays out only a window of [viewportWidth] that follows
 * the scroll. A long history is wider than anything Compose can measure (262,142 px), and drawing only what is in
 * view costs the same however long it is.
 */
private fun Modifier.scrolledWindow(
    scroll: ScrollState,
    contentWidth: Int,
    viewportWidth: Int,
): Modifier =
    layout { measurable, constraints ->
        val window = measurable.measure(constraints.copy(minWidth = viewportWidth, maxWidth = viewportWidth))
        layout(contentWidth, window.height) { window.place(scroll.value, 0) }
    }

/**
 * The labels of the years that get one, by the effort each year starts with. It is decided once for the whole chart,
 * so scrolling never swaps one year's label for another's. Working back from the newest, a year whose label would run
 * into the next labelled one is left out, so a short year gives way to the one after.
 */
private fun yearLabels(
    yearStarts: List<Int>,
    measure: (Int) -> TextLayoutResult,
    x: (Int) -> Float,
    spacing: Float,
): Map<Int, TextLayoutResult> {
    val labels = mutableMapOf<Int, TextLayoutResult>()
    var nextLabel = Float.MAX_VALUE
    yearStarts.asReversed().forEach { index ->
        val label = measure(index)
        if (x(index) + label.size.width + spacing > nextLabel) return@forEach
        labels[index] = label
        nextLabel = x(index)
    }
    return labels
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
        val reach = TREND_WEIGHTS.lastIndex
        for (other in maxOf(0, index - reach)..minOf(values.lastIndex, index + reach)) {
            val weight = TREND_WEIGHTS[abs(other - index)]
            weights += weight
            sum += weight * values[other]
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
    val count = ((high - low) / step).roundToInt().coerceAtLeast(1)
    return (0..count).map { low + it * step }
}

private val PLOT_HEIGHT: Dp = 176.dp
private val YEAR_ROW: Dp = 20.dp
private val MIN_COLUMN: Dp = 30.dp

/**
 * How many efforts, the latest, a screen reader is told of in one go. The list under the chart has them all. Every
 * effort of a long history would take hours to read, and could be more text than Android hands to a screen reader.
 */
private const val DESCRIBED_EFFORTS = 100

/** From this many efforts on, a smoothed trend replaces the line joining them. */
private const val TREND_FROM = 5
private const val TREND_SPREAD = 1.6

/** The weight of an effort by how many places away it is, up to where it is too small for a double to hold. */
private val TREND_WEIGHTS =
    generateSequence(0) { it + 1 }
        .map { exp(-(it / TREND_SPREAD) * (it / TREND_SPREAD) / 2) }
        .takeWhile { it > 0 }
        .toList()
        .toDoubleArray()

private val DURATION_STEPS =
    listOf(1.0, 2.0, 5.0, 10.0, 15.0, 30.0, 60.0, 120.0, 300.0, 600.0, 900.0, 1800.0, 3600.0, 7200.0, 18000.0, 36000.0)
