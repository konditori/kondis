package app.kondis.ui.record

import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.kondis.model.UnitSystem
import app.kondis.recording.RecordingMode
import app.kondis.recording.RecordingState
import app.kondis.ui.theme.KondisTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class RecordDiscardTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun `a paused recording that never got a position can be discarded`() {
        var discarded = 0
        compose.setContent {
            // The vector map's native renderer can't run under Robolectric.
            CompositionLocalProvider(LocalInspectionMode provides true) {
                KondisTheme {
                    RecordScreen(
                        state = RecordingUiState(RecordingState(RecordingMode.Paused, elapsedSeconds = 60)),
                        units = UnitSystem.Metric,
                        onSportChange = {},
                        onStart = {},
                        onPause = {},
                        onResume = {},
                        onFinish = {},
                        onTitleChange = {},
                        onSaveReview = {},
                        onDiscard = { discarded++ },
                        onShareLive = {},
                        onReset = {},
                    )
                }
            }
        }

        compose.onNodeWithText("Finish").assertIsNotEnabled()
        compose.onNodeWithText("Discard activity").performClick()
        assertEquals(0, discarded)
        compose.onNodeWithText("Discard").performClick()
        assertEquals(1, discarded)
    }
}
