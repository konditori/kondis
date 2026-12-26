package app.kondis.ui.detail

import android.app.Application
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.kondis.model.BestEffortHistory
import app.kondis.model.BestEffortHistoryEffort
import app.kondis.model.UnitSystem
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.KondisPanelRow
import app.kondis.ui.theme.KondisTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.math.abs
import kotlin.math.ceil

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h892dp-xxhdpi", application = Application::class)
class EffortHistoryTest {
    @get:Rule
    val compose = createComposeRule()

    private val start = Instant.parse("2000-01-01T07:00:00Z")
    private val plot = SemanticsMatcher.keyIsDefined(SemanticsProperties.HorizontalScrollAxisRange)

    @Test
    fun panelRowsStackIntoOnePanel() {
        val heights = listOf(32.dp, 31.dp, 60.dp, 45.dp)
        compose.setContent {
            KondisTheme {
                Column(Modifier.width(300.dp)) {
                    KondisPanel(Modifier.testTag("panel").fillMaxWidth()) {
                        heights.forEachIndexed { index, height ->
                            Text("Row $index", Modifier.height(height))
                            if (index < heights.lastIndex) Hairline()
                        }
                    }
                    Column(Modifier.testTag("rows").fillMaxWidth()) {
                        heights.forEachIndexed { index, height ->
                            KondisPanelRow(index == 0, index == heights.lastIndex, Modifier.fillMaxWidth()) {
                                Text("Row $index", Modifier.height(height))
                                if (index < heights.lastIndex) Hairline()
                            }
                        }
                    }
                }
            }
        }
        val panel = compose.onNodeWithTag("panel").captureToImage().toPixelMap()
        val rows = compose.onNodeWithTag("rows").captureToImage().toPixelMap()
        assertEquals(panel.width to panel.height, rows.width to rows.height)
        // The corners of a taller panel may round a shade differently.
        val furthest =
            panel.buffer.indices.maxOf { pixel ->
                listOf(
                    0,
                    8,
                    16,
                ).maxOf { abs((panel.buffer[pixel] shr it and 255) - (rows.buffer[pixel] shr it and 255)) }
            }
        assertTrue("the rows differ by $furthest of 255 levels", furthest <= 1)
    }

    @Test
    fun theChartAndTheListOfALongHistoryFollowEachOther() {
        showBestEfforts(efforts(3_000))
        followEachOther()
    }

    @Test
    fun theChartAndTheListFollowEachOtherReadingRightToLeftToo() {
        showBestEfforts(efforts(3_000), LayoutDirection.Rtl)
        followEachOther()
    }

    private fun followEachOther() {
        dragList(40)
        assertChartAndListTogether(3_000)

        // Back through a year or so, slower than a fling and then faster than the list can glide.
        for (step in listOf(17f, 330f)) {
            dragChart(step)
            assertChartAndListTogether(3_000)
        }
    }

    @Test
    fun theyGoOnFollowingAfterBothWereHeldAtOnce() {
        showBestEfforts(efforts(3_000))
        dragList(40)
        val chart = compose.onNode(plot).fetchSemanticsNode().boundsInRoot
        compose.onRoot().performTouchInput {
            down(1, Offset(600f, 2_300f))
            repeat(5) { moveBy(1, Offset(0f, -30f)) }
            down(2, chart.center)
            repeat(10) { moveBy(2, Offset(30f, 0f)) }
            up(2)
            up(1)
        }

        dragChart(17f)
        assertChartAndListTogether(3_000)
        dragList(5)
        assertChartAndListTogether(3_000)
    }

    @Test
    fun theOneThatWasHeldCatchesUpWhenItIsLetGo() {
        showBestEfforts(efforts(3_000))
        dragList(40)
        val chart = compose.onNode(plot).fetchSemanticsNode().boundsInRoot
        val list = Offset(600f, 2_300f)

        // The list is held while the chart moves on and is let go.
        compose.onRoot().performTouchInput {
            down(1, list)
            repeat(5) { moveBy(1, Offset(0f, -30f)) }
            down(2, chart.center)
            repeat(10) { moveBy(2, Offset(30f, 0f)) }
            up(2)
        }
        compose.onRoot().performTouchInput { up(1) }
        assertChartAndListTogether(3_000)

        // And the other way round.
        compose.onRoot().performTouchInput {
            down(1, chart.center)
            repeat(5) { moveBy(1, Offset(30f, 0f)) }
            down(2, list)
            repeat(10) { moveBy(2, Offset(0f, -30f)) }
            up(2)
        }
        compose.onRoot().performTouchInput { up(1) }
        assertChartAndListTogether(3_000)
    }

    @Test
    fun anEffortThatCameTwiceIsShownOnce() {
        val efforts = efforts(6)
        showBestEfforts(efforts + efforts.first() + efforts.last())

        dragList(10)
        compose.onNodeWithText("Run 5").assertExists()
        compose.onNodeWithText("Run 0").assertExists()
    }

    /** A hundred efforts in each year from 1997, newest first, named so that each can be told from the rest. */
    private fun efforts(count: Int): List<BestEffortHistoryEffort> =
        List(count) { index ->
            val at = start.plus(index % 100 * 3L, ChronoUnit.DAYS).toString().drop(4)
            val year = 1_997 + index / 100
            val name = "Run $index"
            BestEffortHistoryEffort("a$index", name, "run", "$year$at", 1.0, 1.0, index + 1, year, index % 100 + 1)
        }.reversed()

    private fun showBestEfforts(
        efforts: List<BestEffortHistoryEffort>,
        direction: LayoutDirection = LayoutDirection.Ltr,
    ) {
        val history = BestEffortHistory("run", "5k", "duration", false, efforts = efforts, options = emptyList())
        compose.setContent {
            KondisTheme {
                CompositionLocalProvider(LocalLayoutDirection provides direction) {
                    BestEffortsScreen(
                        BestEffortsUiState(history = history, loading = false),
                        "run",
                        "5k",
                        UnitSystem.Metric,
                        {},
                        {},
                        { _, _ -> },
                    )
                }
            }
        }
    }

    private fun dragList(steps: Int) =
        compose.onRoot().performTouchInput {
            down(Offset(600f, 2_500f))
            repeat(steps) { moveBy(Offset(0f, -60f)) }
            up()
        }

    private fun dragChart(step: Float) =
        compose.onNode(plot).performTouchInput {
            down(Offset(10f, 200f))
            repeat(30) { moveBy(Offset(step, 0f)) }
            up()
        }

    /** The effort at the chart's right edge is the one whose row starts under the chart, to a part of a row. */
    private fun assertChartAndListTogether(count: Int) {
        val scroll = compose.onNode(plot).fetchSemanticsNode().config[SemanticsProperties.HorizontalScrollAxisRange]
        val column = with(compose.density) { 30.dp.toPx() }
        val charted = count - 1 - (scroll.maxValue() - scroll.value()) / column
        assertTrue("the chart moved, to $charted", charted < count - 2)

        val dates = compose.onNodeWithText(" – ", substring = true).getBoundsInRoot()
        val chartEnd = dates.bottom + 24.dp
        val from = ceil(charted).toInt()
        val top = compose.onNodeWithText("Run $from").getBoundsInRoot().top
        val next = compose.onNodeWithText("Run ${from - 1}").getBoundsInRoot().top
        assertEquals(charted, from - (chartEnd - top) / (next - top), 0.05f)
    }
}
