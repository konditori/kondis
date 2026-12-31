package app.kondis.ui.detail

import android.app.Application
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.PixelMap
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.kondis.ui.theme.KondisTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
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
import kotlin.math.exp
import kotlin.random.Random

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h892dp-xxhdpi", application = Application::class)
class ProgressChartTest {
    @get:Rule
    val compose = createComposeRule()

    private val start = Instant.parse("2000-01-01T07:00:00Z")

    @Test
    fun theGridReachesPastBothEnds() {
        val random = Random(4)
        repeat(2_000) {
            val min = random.nextDouble(0.0, 400.0)
            val max = min + random.nextDouble(0.01, 50.0)
            val ticks = niceTicks(min, max)
            assertTrue("$min to $max gives $ticks", ticks.first() <= min + 1e-6 && ticks.last() >= max - 1e-6)
        }
    }

    @Test
    fun trendIsTheFullGaussianAverageToTheLastBit() {
        val random = Random(1)
        val sizes = listOf(1, 5, 61, 62, 63, 124, 125, 700) + List(200) { random.nextInt(1, 300) }
        val lists =
            sizes.map { size -> List(size) { random.nextDouble(100.0, 20_000.0) } } +
                sizes.map { size -> List(size) { if (random.nextInt(9) == 0) 1e12 else random.nextDouble() } } +
                listOf(emptyList(), List(300) { 0.0 }, List(300) { 1_342.0 })
        lists.forEach { values ->
            assertArrayEquals(
                everyPairTrend(values).map { it.toRawBits() }.toLongArray(),
                smoothTrend(values).map { it.toRawBits() }.toLongArray(),
            )
        }
    }

    /** The trend by its definition: every value weighed for every other. */
    private fun everyPairTrend(values: List<Double>): List<Double> =
        values.indices.map { index ->
            var weights = 0.0
            var sum = 0.0
            values.forEachIndexed { other, value ->
                val distance = (other - index) / 1.6
                val weight = exp(-distance * distance / 2)
                weights += weight
                sum += weight * value
            }
            sum / weights
        }

    /** Compose cannot measure anything wider than 262,142 px, which 2,913 columns of 30 dp are at this density. */
    @Test
    fun everyEffortOfALongHistoryCanBeReachedAndRead() {
        val points = List(10_000) { ProgressPoint(start.plus(it.toLong(), ChronoUnit.DAYS), it.toDouble()) }
        val state = showChart(points)

        compose.onNodeWithText("value 9999").assertIsDisplayed()
        assertEquals(points.lastIndex, compose.runOnIdle { state.newestInView(points.size) })
        for (effort in listOf(0, 1, 2_912, 5_000, 9_998)) {
            compose.runOnIdle { runBlocking { state.scrollTo(effort.toFloat()) } }
            tapEffort(state, effort)
            compose.onNodeWithText("value $effort").assertIsDisplayed()
        }
    }

    @Test
    fun aDotIsDrawnWhereItsEffortIsTappedHoweverFarBack() {
        val points = List(10_000) { ProgressPoint(start.plus(it.toLong(), ChronoUnit.DAYS), (it % 2).toDouble()) }
        val state = showChart(points)
        for (effort in listOf(20, 9_980)) {
            compose.runOnIdle { runBlocking { state.scrollTo(effort.toFloat()) } }
            val before = plotColumn(state, effort)
            tapEffort(state, effort)
            // The ring round a tapped dot changes its column of pixels.
            assertTrue(before != plotColumn(state, effort))
        }
    }

    /** Hours of reading, and with 10,000 efforts more text than Android can hand to a screen reader. */
    @Test
    fun aScreenReaderIsToldOfTheLatestEfforts() {
        showChart(List(10_000) { ProgressPoint(start.plus(it.toLong(), ChronoUnit.DAYS), it.toDouble()) })

        val described =
            compose
                .onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.ContentDescription))
                .fetchSemanticsNode()
                .config[SemanticsProperties.ContentDescription]
                .single()
        assertTrue(described, described.startsWith(": value 9900, "))
        assertTrue(described, described.endsWith(": value 9999"))
    }

    @Test
    fun opensOnTheLatestEffortReadingRightToLeftToo() {
        val points = List(200) { ProgressPoint(start.plus(it.toLong(), ChronoUnit.DAYS), it.toDouble()) }
        val state = showChart(points, LayoutDirection.Rtl)

        assertEquals(points.lastIndex, compose.runOnIdle { state.newestInView(points.size) })
        tapEffort(state, 199)
        compose.onNodeWithText("value 199").assertIsDisplayed()
        // The plot follows the finger: dragged to the right, it shows older efforts.
        compose.onNode(plot).performTouchInput {
            down(Offset(100f, 100f))
            repeat(10) { moveBy(Offset(60f, 0f)) }
            up()
        }
        val newest = compose.runOnIdle { state.newestInView(points.size)!! }
        assertTrue(newest < 199)
        tapEffort(state, newest - 3)
        compose.onNodeWithText("value ${newest - 3}").assertIsDisplayed()
    }

    private fun showChart(
        points: List<ProgressPoint>,
        direction: LayoutDirection = LayoutDirection.Ltr,
    ): ProgressChartState {
        val state = ProgressChartState()
        compose.setContent {
            KondisTheme {
                CompositionLocalProvider(LocalLayoutDirection provides direction) {
                    ProgressChart(points, { "value ${it.toInt()}" }, { "${it.toInt()}" }, { "" }, state = state)
                }
            }
        }
        compose.waitForIdle()
        return state
    }

    private val plot = SemanticsMatcher.keyIsDefined(SemanticsProperties.HorizontalScrollAxisRange)

    private fun effortX(
        state: ProgressChartState,
        effort: Int,
    ) = state.columnPx * (effort + 0.5f) - state.scroll.value

    private fun tapEffort(
        state: ProgressChartState,
        effort: Int,
    ) = compose.onNode(plot).performTouchInput { click(Offset(effortX(state, effort), 100f)) }

    private fun plotColumn(
        state: ProgressChartState,
        effort: Int,
    ): List<Any> {
        val image: PixelMap = compose.onNode(plot).captureToImage().toPixelMap()
        return List(image.height) { image[effortX(state, effort).toInt(), it] }
    }
}
