package app.kondis.ui.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import app.kondis.model.Activity
import app.kondis.model.ActivityMetrics
import app.kondis.model.MatchedRouteHistory
import app.kondis.model.UnitSystem
import app.kondis.ui.detail.MatchedRoutesScreen
import app.kondis.ui.detail.MatchedRoutesUiState
import app.kondis.ui.theme.Kondis
import app.kondis.ui.theme.KondisTheme
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h2000dp-xxhdpi", application = Application::class)
class MatchedRoutesScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun runLight() = capture("matched-runs-light") { Screen(route("run", 1_000.0 / 330, "r12")) }

    @Test
    fun rideDark() = capture("matched-rides-dark", dark = true) { Screen(route("ride", 8.0, "r20")) }

    @Composable
    private fun Screen(history: MatchedRouteHistory) {
        MatchedRoutesScreen(MatchedRoutesUiState(history = history), UnitSystem.Metric, {}, {})
    }

    private fun capture(
        name: String,
        dark: Boolean = false,
        content: @Composable () -> Unit,
    ) {
        compose.setContent {
            KondisTheme(darkTheme = dark) {
                Box(Modifier.fillMaxSize().background(Kondis.colors.page)) { content() }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    /**
     * Twenty-four goes at one route over three years, opened from [source]: around [speed] with a wobble, getting
     * a little faster each year.
     */
    private fun route(
        sport: String,
        speed: Double,
        source: String,
    ): MatchedRouteHistory {
        val wobble = listOf(0.0, 0.06, -0.04, 0.1, -0.08, 0.03, 0.12, -0.02)
        return MatchedRouteHistory(
            sourceActivityId = source,
            activities =
                (0 until 24).map { index ->
                    val year = 2024 + index / 8
                    val month = 3 + index % 8
                    val pace = speed * (1 + (year - 2024) * 0.04 + wobble[index % wobble.size])
                    activity("r$index", sport, "%d-%02d-14T07:30:00Z".format(year, month), pace)
                },
        )
    }

    private fun activity(
        id: String,
        sport: String,
        startedAt: String,
        speed: Double,
    ) = Activity(
        id = id,
        sport = sport,
        name = if (sport == "ride") "Lake loop" else "Morning run",
        description = null,
        excludeFromRankings = false,
        startedAt = startedAt,
        timezoneOffsetMinutes = 60,
        metrics =
            ActivityMetrics(
                elapsedTime = 7_000 / speed + 30,
                movingTime = 7_000 / speed,
                distance = 7_000.0,
                elevationGain = null,
                elevationLoss = null,
                avgSpeed = speed,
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
        createdAt = startedAt,
        updatedAt = startedAt,
    )
}
