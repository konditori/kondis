package app.kondis.ui.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import app.kondis.model.BestEffortHistory
import app.kondis.model.BestEffortHistoryEffort
import app.kondis.model.BestEffortOption
import app.kondis.model.UnitSystem
import app.kondis.strength.E1rmPoint
import app.kondis.strength.ExerciseDetail
import app.kondis.strength.ExerciseLift
import app.kondis.strength.ExerciseSession
import app.kondis.strength.ExerciseSessionSet
import app.kondis.strength.StrengthExercise
import app.kondis.ui.detail.BestEffortsScreen
import app.kondis.ui.detail.BestEffortsUiState
import app.kondis.ui.detail.LiftChoice
import app.kondis.ui.detail.StrengthBestsScreen
import app.kondis.ui.detail.StrengthBestsUiState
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
class BestEffortsScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun runLight() = capture("best-efforts-run-light") { Screen(run, "run", "5k") }

    @Test
    fun rideDark() = capture("best-efforts-ride-dark", dark = true) { Screen(ride, "ride", "power_5m") }

    @Test
    fun strengthLight() = capture("best-efforts-strength-light") { Strength(squat) }

    @Test
    fun strengthDark() = capture("best-efforts-strength-dark", dark = true) { Strength(squat) }

    @Test
    fun strengthEmptyLight() =
        capture("best-efforts-strength-empty-light") { Strength(null, StrengthBestsUiState(loading = false)) }

    @Composable
    private fun Strength(
        detail: ExerciseDetail?,
        state: StrengthBestsUiState =
            StrengthBestsUiState(
                lifts =
                    listOf(
                        LiftChoice("squat", "Squat"),
                        LiftChoice("dl", "Deadlift"),
                        LiftChoice("bench", "Bench press"),
                    ),
                detail = detail,
                loading = false,
            ),
    ) {
        StrengthBestsScreen(state, UnitSystem.Metric, {}, {}, { _, _ -> })
    }

    private fun lift(
        kg: Double,
        reps: Int,
        date: String,
        e1rm: Double? = null,
    ) = ExerciseLift(kg, reps, "w-$date", "a-$date", date, e1rm)

    private val squat: ExerciseDetail by lazy {
        val dates =
            listOf("2026-09-02", "2026-09-20", "2026-10-05", "2026-10-21", "2026-11-08", "2026-11-25", "2026-12-16")
        val tops = listOf(100.0, 105.0, 107.5, 110.0, 112.5, 115.0, 112.5)
        ExerciseDetail(
            exercise = StrengthExercise("squat", "Squat", "barbell", "weight_reps"),
            sessions =
                dates.zip(tops).reversed().map { (date, kg) ->
                    ExerciseSession(
                        workoutId = "w-$date",
                        workoutName = "Leg day",
                        activityId = "a-$date",
                        startedAt = "${date}T17:00:00Z",
                        sets =
                            listOf(ExerciseSessionSet("warmup", 60.0, 5), ExerciseSessionSet("warmup", 80.0, 3)) +
                                List(3) { ExerciseSessionSet("working", kg, 5) },
                        records = if (kg == 115.0) listOf("heaviest", "e1rm") else emptyList(),
                    )
                },
            e1rmSeries =
                dates.zip(tops).map { (date, kg) ->
                    E1rmPoint(
                        "w-$date",
                        "a-$date",
                        "${date}T17:00:00Z",
                        kg * (1 + 5 / 30.0),
                        kg,
                        5,
                    )
                },
            heaviest = lift(115.0, 5, "2026-11-25T17:00:00Z"),
            bestE1rm = lift(115.0, 5, "2026-11-25T17:00:00Z", 115.0 * (1 + 5 / 30.0)),
            repMaxes =
                listOf(
                    lift(125.0, 1, "2026-06-01T17:00:00Z"),
                    lift(120.0, 3, "2026-08-01T17:00:00Z"),
                    lift(115.0, 5, "2026-11-25T17:00:00Z"),
                ),
        )
    }

    @Composable
    private fun Screen(
        history: BestEffortHistory,
        sport: String,
        type: String,
    ) {
        BestEffortsScreen(
            BestEffortsUiState(history = history, loading = false),
            sport,
            type,
            UnitSystem.Metric,
            {},
            {},
            { _, _ -> },
        )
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

    private fun effort(
        id: String,
        name: String,
        date: String,
        value: Double,
        rank: Int,
        sport: String = "run",
    ) = BestEffortHistoryEffort(id, name, sport, date, value, value, rank, date.take(4).toInt(), yearRanks[id] ?: 1)

    private val yearRanks = mapOf("a" to 2, "b" to 1, "c" to 1, "d" to 2, "e" to 3, "f" to 2, "g" to 1)

    private val run =
        BestEffortHistory(
            sport = "run",
            type = "5k",
            valueKind = "duration",
            higherIsBetter = false,
            distance = 5_000.0,
            options =
                listOf("400m", "1k", "half_mile", "1_mile", "2_miles", "5k", "10k", "15k").map {
                    BestEffortOption(it, "duration")
                },
            efforts =
                listOf(
                    effort("a", "Morning run", "2025-04-02T06:00:00Z", 1_421.0, 4),
                    effort("b", "Hill repeats", "2025-09-12T06:00:00Z", 1_388.0, 3),
                    effort("c", "Parkrun", "2026-03-07T09:00:00Z", 1_342.0, 1),
                    effort("d", "Easy evening", "2026-06-20T18:00:00Z", 1_360.0, 2),
                    effort("e", "Long run", "2026-11-28T08:00:00Z", 1_455.0, 5),
                    effort("f", "Tempo", "2024-05-11T08:00:00Z", 1_502.0, 6),
                    effort("g", "Sunday run", "2024-10-02T08:00:00Z", 1_470.0, 7),
                ),
        )

    private val ride =
        BestEffortHistory(
            sport = "ride",
            type = "power_5m",
            valueKind = "power",
            higherIsBetter = true,
            options =
                listOf("10k", "longest_ride", "biggest_climb", "power_5s", "power_1m", "power_5m", "power_20m").map {
                    BestEffortOption(it, if (it.startsWith("power")) "power" else "distance")
                },
            efforts =
                listOf(
                    effort("a", "Island ride", "2026-05-02T06:00:00Z", 284.0, 2, "ride"),
                    effort("b", "Hill climb", "2026-08-12T06:00:00Z", 301.0, 1, "ride"),
                ),
        )
}
