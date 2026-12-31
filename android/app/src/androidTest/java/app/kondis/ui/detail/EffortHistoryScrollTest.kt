package app.kondis.ui.detail

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.ScrollAxisRange
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.TouchInjectionScope
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import app.kondis.model.Activity
import app.kondis.model.ActivityMetrics
import app.kondis.model.BestEffortHistory
import app.kondis.model.BestEffortHistoryEffort
import app.kondis.model.MatchedRouteHistory
import app.kondis.model.UnitSystem
import app.kondis.model.formatDuration
import app.kondis.ui.theme.KondisTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.math.ceil

/**
 * The pinned chart and the history under it, on a real screen with real touches: they follow each other whichever
 * one is moved, through a history longer than one canvas can hold.
 */
class EffortHistoryScrollTest {
    @get:Rule
    val compose = createComposeRule()

    private var opened: String? = null

    @Test
    fun bestEffortsChartAndListFollowEachOther() {
        compose.setContent { BestEfforts() }
        followEachOther(LONG)
    }

    @Test
    fun matchedRoutesChartAndListFollowEachOther() {
        compose.setContent { MatchedRoutes() }
        followEachOther(SHORT)
    }

    @Test
    fun tappingAnEffortReadsItAndTappingARowOpensIt() {
        compose.setContent { BestEfforts() }
        list.performTouchInput { swipeUp() }
        plot.performTouchInput { fling(right = true) }

        val scroll = scroll()
        val viewport = plotBounds().width
        // The effort half-way across the plot.
        val effort = ((scroll.value() + viewport / 2) / column).toInt()
        plot.performTouchInput { click(Offset(column * (effort + 0.5f) - scroll.value(), centerY)) }
        val plotTop = plotBounds().top
        assertTrue(
            "the chart reads effort $effort",
            compose
                .onAllNodesWithText(formatDuration(seconds(effort)))
                .fetchSemanticsNodes()
                .any { it.boundsInRoot.bottom <= plotTop },
        )

        val row = ceil(charted(LONG)).toInt() - 1
        compose.onNodeWithText("Run $row").performClick()
        assertEquals("a$row", opened)
    }

    @Test
    fun aRestoredScreenOfAnotherSizeKeepsItsPlaceAndGoesOnFollowing() {
        var share by mutableFloatStateOf(1f)
        val restoration = StateRestorationTester(compose)
        restoration.setContent { Box(Modifier.fillMaxWidth(share)) { BestEfforts() } }
        list.performTouchInput { swipeUp() }
        list.performTouchInput { swipeUp() }
        val row = ceil(charted(LONG)).toInt()

        share = 0.8f
        restoration.emulateSavedInstanceStateRestore()

        compose.onNodeWithText("Run $row").assertExists()
        list.performTouchInput { swipe(center, center - Offset(0f, 300f), 600) }
        assertTogether(LONG)
        plot.performTouchInput { fling(right = true) }
        assertTogether(LONG)
    }

    private fun followEachOther(count: Int) {
        assertEquals("opens on the newest", scroll().maxValue(), scroll().value(), 0f)

        // The list leads: a fling, and then a slow drag back.
        list.performTouchInput { swipeUp() }
        val afterFling = assertTogether(count)
        list.performTouchInput { swipe(center, center + Offset(0f, 200f), 1_500) }
        assertTrue("the chart goes back with the list", assertTogether(count) > afterFling)

        // The chart leads: a slow drag, flings far back, and a fling towards the newest.
        plot.performTouchInput { swipe(centerLeft + Offset(20f, 0f), center, 1_500) }
        assertTogether(count)
        repeat(3) { plot.performTouchInput { fling(right = true) } }
        val farBack = assertTogether(count)
        plot.performTouchInput { fling(right = false) }
        assertTrue("the chart flies towards the newest", assertTogether(count) > farBack)

        // The list leads again.
        list.performTouchInput { swipeDown() }
        assertTogether(count)
    }

    /** The effort at the chart's right edge is the one whose row starts under the chart, to a part of a row. */
    private fun assertTogether(count: Int): Float {
        val charted = charted(count)
        val from = ceil(charted).toInt()
        assertTrue("the efforts moved off the newest, to $charted", from < count - 1)
        assertTrue("and not all the way to the oldest", from > 0)
        val chartEnd = compose.onNodeWithText(" – ", substring = true).bounds().bottom + 24 * compose.density.density
        val top = rowTop(from)
        val next = rowTop(from - 1)
        assertEquals(charted, from - (chartEnd - top) / (next - top), 0.1f)
        return charted
    }

    /** Where the chart is scrolled to, in efforts. */
    private fun charted(count: Int): Float = count - 1 - scroll().run { maxValue() - value() } / column

    private fun scroll(): ScrollAxisRange =
        plot.fetchSemanticsNode().config[SemanticsProperties.HorizontalScrollAxisRange]

    private fun plotBounds(): Rect = plot.bounds()

    /**
     * Not by positionInRoot: when the list uses the layout of a year's first row again for one further down, Compose
     * goes on giving that 16 dp too low, while the row is drawn, tapped and read out in its right place.
     */
    private fun rowTop(effort: Int): Float =
        compose
            .onNodeWithText("Run $effort")
            .fetchSemanticsNode()
            .boundsInRoot.top

    private fun SemanticsNodeInteraction.bounds(): Rect =
        fetchSemanticsNode().run { Rect(positionInRoot, Size(size.width.toFloat(), size.height.toFloat())) }

    private val column get() = with(compose.density) { 30.dp.toPx() }

    private val list get() =
        compose.onNode(
            hasScrollToIndexAction() and SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange),
        )

    /** The chart's plot, the only thing in view that scrolls sideways once the choice of effort is out of it. */
    private val plot get() =
        compose.onNode(
            SemanticsMatcher.keyIsDefined(SemanticsProperties.HorizontalScrollAxisRange) and
                !hasScrollToIndexAction(),
        )

    private fun TouchInjectionScope.fling(right: Boolean) =
        if (right) swipeRight(durationMillis = 100) else swipeLeft(durationMillis = 100)

    @Composable
    private fun BestEfforts() {
        KondisTheme {
            Box(Modifier.fillMaxSize()) {
                BestEffortsScreen(
                    BestEffortsUiState(history = bestEfforts, loading = false),
                    "run",
                    "5k",
                    UnitSystem.Metric,
                    {},
                    { opened = it },
                    { _, _ -> },
                )
            }
        }
    }

    @Composable
    private fun MatchedRoutes() {
        KondisTheme { MatchedRoutesScreen(MatchedRoutesUiState(history = matchedRoutes), UnitSystem.Metric, {}, {}) }
    }

    /** An effort every third day, up to [count] of them, so that a year holds about 120. */
    private fun startedAt(effort: Int): String =
        Instant.parse("2000-01-01T12:00:00Z").plus(effort * 3L, ChronoUnit.DAYS).toString()

    /** A time of its own for every effort, so that the chart's reading tells which one it is. */
    private fun seconds(effort: Int): Double = 1_000.0 + effort

    private val bestEfforts =
        BestEffortHistory(
            sport = "run",
            type = "5k",
            valueKind = "duration",
            higherIsBetter = false,
            efforts =
                (0 until LONG).reversed().map { effort ->
                    BestEffortHistoryEffort(
                        activityId = "a$effort",
                        activityName = "Run $effort",
                        sport = "run",
                        startedAt = startedAt(effort),
                        elapsedTime = seconds(effort),
                        value = seconds(effort),
                        overallRank = effort + 1,
                        year = startedAt(effort).take(4).toInt(),
                        yearRank = 4,
                    )
                },
        )

    private val matchedRoutes =
        MatchedRouteHistory(
            sourceActivityId = "a${SHORT - 1}",
            activities =
                (0 until SHORT).map { effort ->
                    Activity(
                        id = "a$effort",
                        sport = "run",
                        name = "Run $effort",
                        description = null,
                        excludeFromRankings = false,
                        startedAt = startedAt(effort),
                        timezoneOffsetMinutes = 0,
                        metrics =
                            ActivityMetrics(
                                elapsedTime = seconds(effort),
                                movingTime = seconds(effort),
                                distance = 5_000.0,
                                elevationGain = null,
                                elevationLoss = null,
                                avgSpeed = 5_000 / seconds(effort),
                                maxSpeed = null,
                                avgHr = null,
                                maxHr = null,
                                avgCadence = null,
                                maxCadence = null,
                                avgPower = null,
                                maxPower = null,
                                normalizedPower = null,
                                calories = null,
                            ),
                        createdAt = startedAt(effort),
                        updatedAt = startedAt(effort),
                    )
                },
        )
}

/** More efforts than one canvas as wide as them all could hold on the emulator, where that ends at 3,328. */
private const val LONG = 4_000
private const val SHORT = 600
