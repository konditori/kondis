package app.kondis.ui.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import app.kondis.takeout.ResumeOption
import app.kondis.takeout.TakeoutArchive
import app.kondis.takeout.TakeoutFailure
import app.kondis.takeout.TakeoutImport
import app.kondis.takeout.TakeoutNotice
import app.kondis.takeout.TakeoutScreen
import app.kondis.takeout.TakeoutSource
import app.kondis.takeout.TakeoutState
import app.kondis.takeout.TakeoutStatus
import app.kondis.takeout.overallPercent
import app.kondis.ui.theme.Kondis
import app.kondis.ui.theme.KondisTheme
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * Renders the takeout screen at each stage, and the intro of each source. Run with
 * `./gradlew :app:recordRoborazziDebug --tests '*TakeoutScreenshotTest*'`; images land in app/build/outputs/roborazzi.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h1000dp-xxhdpi", application = Application::class)
class TakeoutScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun introLight() = capture("takeout-intro-light", TakeoutState(loading = false, sizeLimit = 8_000_000_000))

    @Test
    fun kondisIntroLight() =
        capture(
            "takeout-kondis-intro-light",
            TakeoutState(loading = false, sizeLimit = 8_000_000_000),
            source = TakeoutSource.Kondis,
        )

    @Test
    fun uploadingLight() = capture("takeout-uploading-light", uploading)

    @Test
    fun uploadingDark() = capture("takeout-uploading-dark", uploading, dark = true)

    @Test
    fun retryingLight() = capture("takeout-retrying-light", uploading.copy(retrying = true))

    @Test
    fun resumeLight() =
        capture(
            "takeout-resume-light",
            uploading.copy(
                uploading = false,
                sentBytes = null,
                resume = ResumeOption("export_123.zip", fileAvailable = false),
            ),
        )

    @Test
    fun blockedLight() =
        capture(
            "takeout-blocked-light",
            uploading.copy(
                uploading = false,
                sentBytes = null,
                resume = ResumeOption("export_123.zip", fileAvailable = true),
                notice = TakeoutNotice("takeout_blocked", TakeoutSource.Strava.apiPath),
            ),
        )

    @Test
    fun processingLight() = capture("takeout-processing-light", processing)

    @Test
    fun processingDark() = capture("takeout-processing-dark", processing, dark = true)

    @Test
    fun doneLight() = capture("takeout-done-light", done)

    private fun capture(
        name: String,
        state: TakeoutState,
        dark: Boolean = false,
        source: TakeoutSource = TakeoutSource.Strava,
    ) {
        compose.setContent {
            KondisTheme(darkTheme = dark) {
                Box(Modifier.fillMaxSize().background(Kondis.colors.page)) {
                    TakeoutScreen(
                        source = source,
                        state = state,
                        onBack = {},
                        onChooseFile = {},
                        onResume = {},
                        onStop = {},
                        onImportAnother = {},
                        now = Instant.parse("2026-12-17T10:03:12Z"),
                    )
                }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    private companion object {
        val receiving =
            TakeoutImport(
                importId = "import-1",
                status = TakeoutStatus.Receiving.wire,
                archive = TakeoutArchive("export_123.zip", 734_003_200, 234_881_024, 16_777_216),
                createdAt = "2026-12-17T10:00:00Z",
                updatedAt = "2026-12-17T10:03:00Z",
            )

        val uploading =
            TakeoutState(
                loading = false,
                import = receiving,
                sentBytes = 243_000_000,
                uploading = true,
                bytesPerSecond = 17_200_000.0,
                percent = overallPercent(receiving, 243_000_000),
            )

        val unpacking =
            receiving.copy(
                status = TakeoutStatus.Uploading.wire,
                archive = receiving.archive!!.copy(received = 734_003_200),
                total = 812,
                uploaded = 400,
                processed = 350,
            )

        val processing = TakeoutState(loading = false, import = unpacking, percent = overallPercent(unpacking))

        val finished =
            unpacking.copy(
                status = TakeoutStatus.Completed.wire,
                uploaded = 812,
                processed = 812,
                failed = 2,
                duplicates = 40,
                failures =
                    listOf(
                        TakeoutFailure("activity:activities/123.fit.gz", "Morning run", "The file has no records"),
                        TakeoutFailure("activity:activities/456.gpx", null, "Unsupported sport"),
                    ),
                updatedAt = "2026-12-17T10:09:00Z",
            )

        val done = TakeoutState(loading = false, import = finished, percent = 100)
    }
}
