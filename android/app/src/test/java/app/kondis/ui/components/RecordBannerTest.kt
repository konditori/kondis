package app.kondis.ui.components

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import app.kondis.data.testActivity
import app.kondis.model.BestEffortSummary
import app.kondis.model.UnitSystem
import app.kondis.ui.theme.KondisTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class RecordBannerTest {
    @get:Rule
    val compose = createComposeRule()

    private var activity by mutableStateOf(record("5k", rank = 1, owner = "user-2"))

    private fun record(
        type: String,
        rank: Int,
        owner: String?,
    ) = testActivity(0).copy(
        userId = owner,
        topBestEfforts = listOf(BestEffortSummary(type = type, value = 1.0, overallRank = rank, yearRank = 1)),
    )

    private fun show() =
        compose.setContent {
            KondisTheme { ActivityCard(activity, UnitSystem.Metric, onClick = {}, viewerId = "user-1") }
        }

    @Test
    fun `a record is the one's who set it`() {
        show()
        compose.onNodeWithText("This athlete’s fastest 5K!").assertExists()

        activity = record("power_20m", rank = 2, owner = "user-1")
        compose.onNodeWithText("Your 2nd highest power for 20 min!").assertExists()

        // Recorded on this phone and not uploaded yet.
        activity = record("longest_ride", rank = 3, owner = null)
        compose.onNodeWithText("Your 3rd longest ride!").assertExists()
    }

    @Test
    fun `the banner is about the best of several records`() {
        activity =
            testActivity(0).copy(
                topBestEfforts =
                    listOf("100k" to 8, "elevation_gain" to 1, "biggest_climb" to 3).map { (type, rank) ->
                        BestEffortSummary(type = type, value = 1.0, overallRank = rank, yearRank = 1)
                    },
            )
        assertEquals("elevation_gain", activity.personalRecord()?.type)
    }

    @Test
    fun `a record speaks the phone's language`() {
        RuntimeEnvironment.setQualifiers("+sv")
        show()

        compose.onNodeWithText("Atletens snabbaste 5K!").assertExists()
    }
}
