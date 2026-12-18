package app.kondis.ui.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import app.kondis.model.UnitSystem
import app.kondis.strength.ActiveStrengthScreen
import app.kondis.strength.ExerciseOptionsSheet
import app.kondis.strength.GYMS_PAGE
import app.kondis.strength.GYM_PAGE
import app.kondis.strength.Gym
import app.kondis.strength.GymPlate
import app.kondis.strength.KG_PER_LB
import app.kondis.strength.PlateCalculatorScreen
import app.kondis.strength.SetOptionsSheet
import app.kondis.strength.SetStatsSection
import app.kondis.strength.StrengthActions
import app.kondis.strength.StrengthBests
import app.kondis.strength.StrengthBlock
import app.kondis.strength.StrengthCatalog
import app.kondis.strength.StrengthCheckIn
import app.kondis.strength.StrengthContext
import app.kondis.strength.StrengthDocument
import app.kondis.strength.StrengthExercise
import app.kondis.strength.StrengthFinishScreen
import app.kondis.strength.StrengthHome
import app.kondis.strength.StrengthKeypad
import app.kondis.strength.StrengthPicker
import app.kondis.strength.StrengthPreferences
import app.kondis.strength.StrengthRoutine
import app.kondis.strength.StrengthSet
import app.kondis.strength.StrengthSnapshot
import app.kondis.strength.StrengthSummary
import app.kondis.strength.StrengthWorkout
import app.kondis.strength.newGym
import app.kondis.ui.theme.Kondis
import app.kondis.ui.theme.KondisTheme
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.RobolectricDeviceQualifiers
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import kotlinx.serialization.json.JsonObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * Renders strength training and an open workout in both themes for design review. Run with
 * `./gradlew :app:recordRoborazziDebug --tests '*StrengthScreenshotTest*'`;
 * images land in app/build/outputs/roborazzi.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = RobolectricDeviceQualifiers.Pixel7, application = Application::class)
class StrengthScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun trainLight() = capture("strength-train-light") { Home() }

    @Test
    fun trainDark() = capture("strength-train-dark", dark = true) { Home() }

    @Test
    fun workoutLight() = capture("strength-workout-light") { Workout(restTimer = false) }

    @Test
    fun workoutDark() = capture("strength-workout-dark", dark = true) { Workout() }

    @Test
    fun finishDark() =
        capture("strength-finish-dark", dark = true) {
            StrengthFinishScreen(document.workout, now, busy = false, error = null, onClose = {}) { _, _, _, _ -> }
        }

    @Test
    fun setOptionsDark() =
        capture("strength-set-options-dark", dark = true, sheet = true) {
            val set = document.workout.blocks[0].sets[2]
            SetOptionsSheet(
                "Bench press",
                "Set 2 · 85 kg × 4 reps",
                set.copy(rpe = 9.5),
                scale = "rpe",
                stats =
                    SetStatsSection(
                        listOf(
                            "e1RM" to "96 kg",
                            "e1RM at RPE 9.5" to "99 kg",
                            "Of your best e1RM" to "94%",
                            "Most reps at 85 kg or more" to "5",
                        ),
                        null,
                    ),
                showPlates = true,
                canMoveUp = true,
                canMoveDown = true,
                onChange = {},
                onPlates = {},
                onMove = {},
                onDelete = {},
                onClose = {},
            )
        }

    @Test
    fun exerciseOptionsDark() =
        capture("strength-exercise-options-dark", dark = true, sheet = true) {
            ExerciseOptionsSheet(
                "Bench press",
                document.workout.blocks[0],
                warmups = "Warm up to 85 kg",
                onWarmups = {},
                defaultRestSeconds = 120,
                canMoveUp = false,
                canMoveDown = true,
                onChange = {},
                onMove = {},
                onRemove = {},
                onClose = {},
            )
        }

    @Test
    fun pickerDark() =
        capture("strength-picker-dark", dark = true, sheet = true) {
            StrengthPicker(catalog.exercises, onClose = {}) { _, _ -> }
        }

    @Test
    fun keypadDark() =
        capture("strength-keypad-dark", dark = true, sheet = true) {
            val set = document.workout.blocks[0].sets[3]
            StrengthKeypad(set, "weight", StrengthPreferences(), bench, {}) {}
        }

    @Test
    fun platesDark() = capture("strength-plates-dark", dark = true) { Plates() }

    @Test
    fun platesPoundsLight() =
        capture("strength-plates-pounds-light") {
            Plates(set = plateSet.copy(weightKg = 187.5 * KG_PER_LB, enteredUnit = "lb"))
        }

    @Test
    fun platesSetupDark() = capture("strength-plates-setup-dark", dark = true, sheet = true) { Plates(setup = true) }

    @Test
    fun gymsDark() = capture("strength-gyms-dark", dark = true) { Plates(page = GYMS_PAGE) }

    @Test
    fun gymEditorDark() = capture("strength-gym-editor-dark", dark = true) { Plates(page = GYM_PAGE + "home") }

    @Composable
    private fun Plates(
        set: StrengthSet = plateSet,
        page: String? = null,
        setup: Boolean = false,
    ) = PlateCalculatorScreen(
        set = set,
        exerciseBarKg = null,
        preferences = StrengthPreferences(gyms = gyms),
        error = null,
        onClose = {},
        onSaveGyms = {},
        startPage = page,
        startWithSetup = setup,
        onSave = {},
    )

    @OptIn(ExperimentalRoborazziApi::class)
    private fun capture(
        name: String,
        dark: Boolean = false,
        sheet: Boolean = false,
        content: @Composable () -> Unit,
    ) {
        compose.setContent {
            KondisTheme(darkTheme = dark) {
                Box(Modifier.fillMaxSize().background(Kondis.colors.page)) { content() }
            }
        }
        val path = "build/outputs/roborazzi/$name.png"
        // A modal sheet is its own window, so it only shows up in a capture of the whole screen.
        if (sheet) captureScreenRoboImage(path) else compose.onRoot().captureRoboImage(path)
    }

    @Composable
    private fun Home() =
        StrengthHome(
            snapshot = StrengthSnapshot(catalog = catalog),
            busy = false,
            error = null,
            onBack = {},
            onStart = { _, _ -> },
        )

    @Composable
    private fun Workout(restTimer: Boolean = true) =
        ActiveStrengthScreen(
            document =
                document.copy(
                    context = document.context.copy(preferences = StrengthPreferences(restTimer = restTimer)),
                ),
            catalog = catalog,
            units = UnitSystem.Metric,
            busy = false,
            error = null,
            viewModel = NoActions,
            onActivityClick = {},
        )

    private object NoActions : StrengthActions {
        override fun addExercise(
            id: String,
            copy: Boolean,
        ) = Unit

        override fun edit(
            block: StrengthBlock,
            updated: StrengthSet,
        ) = Unit

        override fun removeSet(id: String) = Unit

        override fun removeExercise(id: String) = Unit

        override fun editExercise(block: StrengthBlock) = Unit

        override fun moveExercise(
            block: StrengthBlock,
            up: Boolean,
        ) = Unit

        override fun moveSet(
            block: StrengthBlock,
            set: StrengthSet,
            up: Boolean,
        ) = Unit

        override fun addSet(
            block: StrengthBlock,
            kind: String,
        ) = Unit

        override fun toggle(
            block: StrengthBlock,
            set: StrengthSet,
        ): String? = null

        override fun pause(paused: Boolean) = Unit

        override fun rest(seconds: Int) = Unit

        override fun restTimer(on: Boolean) = Unit

        override fun saveGyms(gyms: List<Gym>) = Unit

        override fun locate() = Unit

        override fun finish(
            name: String,
            notes: String,
            checkIn: StrengthCheckIn,
            complete: Boolean,
            onSaved: (String) -> Unit,
        ) = Unit

        override fun discard() = Unit
    }

    private companion object {
        val now: Instant = Instant.now()

        val plateSet = StrengthSet("p1", 1.0, weightKg = 81.0, reps = 5)

        // A home gym with a few plates of its own colour and the collar on, and a US gym in pounds.
        val gyms =
            listOf(
                newGym("kg", "Home", id = "home").copy(
                    active = true,
                    collarOn = true,
                    plates =
                        listOf(
                            GymPlate(25.0, 4),
                            GymPlate(20.0, 2, "#7A4FA3"),
                            GymPlate(15.0),
                            GymPlate(10.0),
                            GymPlate(5.0),
                            GymPlate(2.5),
                            GymPlate(1.25),
                        ),
                ),
                newGym("kg", "Hotel", id = "hotel"),
                newGym("lb", id = "us").copy(active = true),
            )

        fun ago(seconds: Long) = now.minusSeconds(seconds).toString()

        val bench = StrengthExercise("bench", "Bench press", "barbell", "weight_reps", useCount = 24)
        val squat = StrengthExercise("squat", "Back squat", "barbell", "weight_reps", useCount = 20)
        val pullUp = StrengthExercise("pullup", "Pull-up", "bodyweight", "reps", useCount = 12)
        val row = StrengthExercise("row", "Barbell row", "barbell", "weight_reps", useCount = 9)

        val document =
            StrengthDocument(
                workout =
                    StrengthWorkout(
                        id = "w1",
                        name = "Upper / lower A",
                        status = "active",
                        startedAt = ago(1_980),
                        restStartedAt = ago(40),
                        restEndsAt = now.plusSeconds(80).toString(),
                        blocks =
                            listOf(
                                StrengthBlock(
                                    "b1",
                                    "bench",
                                    1.0,
                                    note = "Pause each rep on the chest",
                                    sets =
                                        listOf(
                                            StrengthSet("s1", 0.5, "warmup", 40.0, reps = 10, completedAt = ago(1_500)),
                                            StrengthSet(
                                                "s2",
                                                1.0,
                                                weightKg = 80.0,
                                                reps = 5,
                                                rpe = 8.0,
                                                completedAt = ago(1_200),
                                            ),
                                            StrengthSet(
                                                "s3",
                                                2.0,
                                                weightKg = 85.0,
                                                reps = 4,
                                                failed = true,
                                                note = "Lost it at the top",
                                                completedAt = ago(900),
                                            ),
                                            StrengthSet("s4", 3.0, weightKg = 70.0, reps = 12, maxReps = true),
                                        ),
                                ),
                                StrengthBlock(
                                    "b2",
                                    "squat",
                                    2.0,
                                    sets =
                                        listOf(
                                            StrengthSet(
                                                "s5",
                                                1.0,
                                                targetWeightKg = 100.0,
                                                targetReps = 5,
                                                targetRpe = 7.5,
                                            ),
                                            StrengthSet("s6", 2.0, targetWeightKg = 100.0, targetReps = 5),
                                        ),
                                ),
                                StrengthBlock(
                                    "b3",
                                    "pullup",
                                    3.0,
                                    sets = listOf(StrengthSet("s7", 1.0, reps = 8, completedAt = ago(60))),
                                ),
                            ),
                    ),
                context =
                    StrengthContext(
                        exercises = listOf(bench, squat, pullUp),
                        bests =
                            listOf(
                                StrengthBests("bench", e1rm = 96.0, heaviestKg = 82.5),
                                StrengthBests("squat", e1rm = 130.0, heaviestKg = 115.0),
                                StrengthBests("pullup", e1rm = null),
                            ),
                    ),
            )

        val catalog =
            StrengthCatalog(
                exercises = listOf(bench, squat, pullUp, row),
                routines =
                    listOf(
                        StrengthRoutine("r1", "Upper / lower A", plan = JsonObject(emptyMap())),
                        StrengthRoutine("r2", "Upper / lower B", plan = JsonObject(emptyMap())),
                    ),
                history =
                    listOf(
                        StrengthWorkout(
                            id = "h1",
                            name = "Upper / lower B",
                            startedAt = ago(2 * 86_400),
                            activityId = "a1",
                            summary = StrengthSummary(3_720, 15, 92, 6_840.0, 1),
                        ),
                        StrengthWorkout(
                            id = "h2",
                            name = "Upper / lower A",
                            startedAt = ago(4 * 86_400),
                            activityId = "a2",
                            summary = StrengthSummary(3_300, 14, 80, 6_120.0, 0),
                        ),
                    ),
            )
    }
}
