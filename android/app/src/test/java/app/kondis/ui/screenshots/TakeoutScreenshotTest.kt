package app.kondis.ui.screenshots

import app.kondis.takeout.ResumeOption
import app.kondis.takeout.TakeoutArchive
import app.kondis.takeout.TakeoutFailure
import app.kondis.takeout.TakeoutImport
import app.kondis.takeout.TakeoutScreen
import app.kondis.takeout.TakeoutSource
import app.kondis.takeout.TakeoutState
import app.kondis.takeout.TakeoutStatus
import app.kondis.takeout.overallPercent
import app.kondis.ui.components.ActionError
import app.kondis.ui.theme.Kondis
import org.junit.Test
import org.robolectric.annotation.Config
import java.time.Instant

/**
 * Renders the takeout screen at each stage, and the intro of each source. Run with
 * `./gradlew :app:recordRoborazziDebug --tests '*TakeoutScreenshotTest*'`; images land in app/build/outputs/roborazzi.
 */
@Config(qualifiers = "w412dp-h1000dp-xxhdpi")
class TakeoutScreenshotTest : ScreenshotTest() {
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
    fun blockedLight() =
        capture(
            "takeout-blocked-light",
            uploading.copy(
                uploading = false,
                sentBytes = null,
                resume = ResumeOption("export_123.zip", fileAvailable = true),
                notice = ActionError("takeout_blocked", argument = TakeoutSource.Strava.apiPath),
            ),
        )

    @Test
    fun processingLight() = capture("takeout-processing-light", processing)

    @Test
    fun doneLight() = capture("takeout-done-light", done)

    private fun capture(
        name: String,
        state: TakeoutState,
        source: TakeoutSource = TakeoutSource.Strava,
    ) {
        capture(name) {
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
