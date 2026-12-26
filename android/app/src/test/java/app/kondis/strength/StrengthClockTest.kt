package app.kondis.strength

import android.app.Application
import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import app.kondis.model.UnitSystem
import app.kondis.ui.theme.KondisTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.lang.reflect.Proxy
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

/** The clocks of the workout screen, with a wall clock that goes at the pace of the test's frames. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class StrengthClockTest {
    @get:Rule
    val compose = createComposeRule()

    private val time =
        object : Clock() {
            override fun instant(): Instant = START.plusMillis(compose.mainClock.currentTime)

            override fun getZone(): ZoneId = ZoneOffset.UTC

            override fun withZone(zone: ZoneId?) = this
        }

    private var document by mutableStateOf(
        StrengthDocument(
            StrengthWorkout(
                id = "w1",
                name = "Push",
                status = "active",
                startedAt = START.minusSeconds(3_590).toString(),
                blocks = listOf(StrengthBlock("b1", "bench", 1.0, sets = listOf(StrengthSet("s1", 1.0)))),
            ),
            StrengthContext(exercises = listOf(StrengthExercise("bench", "Bench press", "barbell", "weight_reps"))),
        ),
    )

    private val actions =
        Proxy.newProxyInstance(javaClass.classLoader, arrayOf(StrengthActions::class.java)) { self, method, arguments ->
            if (method.name == "equals") self === arguments[0] else null
        } as StrengthActions

    private fun open() {
        compose.mainClock.autoAdvance = false
        compose.setContent {
            KondisTheme {
                ActiveStrengthScreen(document, StrengthCatalog(), UnitSystem.Metric, false, null, actions, {}, time)
            }
        }
        pass(300)
    }

    private fun change(edit: StrengthWorkout.() -> StrengthWorkout) {
        document = document.copy(workout = document.workout.edit())
        Snapshot.sendApplyNotifications()
        pass(50)
    }

    private fun shows(text: String) {
        compose.onNodeWithText(text).assertIsDisplayed()
    }

    private fun pass(millis: Long) = compose.mainClock.advanceTimeBy(millis)

    @Test
    fun `the workout clock goes on by the second and stops in a pause`() {
        open()
        shows("59:50")
        pass(5_000)
        shows("59:55")
        pass(5_000)
        shows("1:00:00")
        val paused = time.instant()
        change { copy(pausedAt = paused.toString()) }
        shows("1:00:00")
        shows("00:00")
        pass(3_300)
        shows("1:00:00")
        shows("00:03")
        change { copy(pausedAt = null, pausedSeconds = 3) }
        pass(700)
        shows("1:00:01")
    }

    @Test
    fun `a rest counts down, and its bar goes when it is over`() {
        open()
        compose.onNodeWithText("Stop rest").assertDoesNotExist()
        val start = time.instant()
        change { copy(restStartedAt = start.toString(), restEndsAt = start.plusSeconds(5).toString()) }
        pass(300)
        shows("00:05")
        compose.onNodeWithText("Stop rest").assertIsDisplayed()
        pass(1_000)
        shows("00:04")
        // Another set rests longer.
        change { copy(restEndsAt = start.plusSeconds(10).toString()) }
        shows("00:09")
        pass(8_000)
        shows("00:01")
        pass(1_000)
        compose.onNodeWithText("Stop rest").assertDoesNotExist()
    }

    @OptIn(InternalComposeTracingApi::class)
    @Test
    fun `a tick redraws the clocks and not the workout`() {
        open()
        val start = time.instant()
        change { copy(restStartedAt = start.toString(), restEndsAt = start.plusSeconds(60).toString()) }
        pass(500)
        val redrawn = mutableListOf<String>()
        Composer.setTracer(
            object : CompositionTracer {
                override fun traceEventStart(
                    key: Int,
                    dirty1: Int,
                    dirty2: Int,
                    info: String,
                ) {
                    if (info.startsWith("app.kondis.")) redrawn += info.substringBefore(" (").substringAfterLast('.')
                }

                override fun traceEventEnd() = Unit

                override fun isTraceInProgress() = true
            },
        )
        try {
            pass(10_000)
        } finally {
            Composer.setTracer(null)
        }
        shows("00:50")
        // The workout's own time and the rest's, once a second each.
        assertEquals(mapOf("ClockText" to 20), redrawn.groupingBy { it }.eachCount())
    }

    private companion object {
        val START: Instant = Instant.parse("2026-12-24T10:00:00Z")
    }
}
