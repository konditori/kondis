package app.kondis.ui.detail

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityUpdate
import app.kondis.model.UnitSystem
import app.kondis.ui.components.ActionError
import app.kondis.ui.theme.KondisTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w400dp-h2000dp")
class ActivityPageActionsTest {
    @get:Rule
    val compose = createComposeRule()

    private val updates = mutableListOf<ActivityUpdate>()
    private val comments = mutableListOf<String>()
    private var state by mutableStateOf(DetailUiState(activity = activity(owner = "user-1"), ownId = "user-1"))

    private fun activity(owner: String) =
        ActivityDetail(
            id = "a",
            userId = owner,
            sport = "run",
            name = "Run",
            description = null,
            excludeFromRankings = false,
            startedAt = "2026-12-20T10:00:00Z",
            timezoneOffsetMinutes = 60,
            metrics = null,
            createdAt = "2026-12-20T11:00:00Z",
            updatedAt = "2026-12-20T11:00:00Z",
            track = null,
            analysis = null,
            bestEfforts = null,
            matchedRouteCount = null,
        )

    private fun showPage() =
        compose.setContent {
            KondisTheme {
                ActivityDetailScreen(
                    state = state,
                    units = UnitSystem.Metric,
                    onBack = {},
                    onMatchedRoutes = {},
                    onBestEfforts = { _, _ -> },
                    onDiscussion = {},
                    onDeleted = {},
                    onUpdate = { update, _ -> updates += update },
                    onDelete = {},
                    onRefresh = {},
                    onLike = {},
                    onAddImages = {},
                    onLoadImage = { _, _ -> null },
                )
            }
        }

    @Test
    fun `only the owner gets the menu to change the activity`() {
        showPage()
        compose.onNodeWithTag("activity-more-options").assertIsDisplayed()

        state = state.copy(activity = activity(owner = "user-2"))

        compose.onAllNodesWithTag("activity-more-options").assertCountEquals(0)
    }

    @Test
    fun `the editor keeps what was typed until it is saved`() {
        showPage()
        compose.onNodeWithTag("activity-more-options").performClick()
        compose.onNodeWithTag("activity-edit").performClick()
        compose.onNodeWithText("Description").performTextInput("Windy")
        compose.onNodeWithText("Save").performScrollTo().performClick()
        assertEquals("Windy", updates.single().description)

        state = state.copy(mutationError = ActionError("could_not_save_activity", "timeout"))

        compose.onNodeWithText("Windy").assertExists()
        compose.onNodeWithText("Could not save the activity. Please try again.").assertExists()

        state = state.copy(mutationError = null, saves = 1)

        compose.onAllNodesWithTag("activity-editor").assertCountEquals(0)
    }

    @Test
    fun `a failure outside the editor is shown on the page`() {
        state = state.copy(mutationError = ActionError("could_not_update_like", "timeout"))
        showPage()

        compose.onNodeWithText("Could not update the like.").assertIsDisplayed()
    }

    @Test
    fun `a comment stays in its field until it is posted`() {
        compose.setContent {
            KondisTheme {
                ActivityDiscussionScreen(
                    activity = state.activity,
                    units = UnitSystem.Metric,
                    comments = state.comments,
                    loading = false,
                    commenting = state.commenting,
                    posted = state.commentsPosted,
                    error = state.commentError,
                    onBack = {},
                    onRefresh = {},
                    onComment = { comments += it },
                    onLoadImage = { _, _ -> null },
                )
            }
        }
        compose.onNodeWithText("Add a comment").performTextInput("Nice")
        compose.onNodeWithContentDescription("Post").performClick()
        assertEquals(listOf("Nice"), comments)

        state = state.copy(commentError = ActionError("could_not_post_comment", "timeout"))

        compose.onNodeWithText("Nice").assertIsDisplayed()
        compose.onNodeWithText("Could not post the comment.").assertIsDisplayed()

        state = state.copy(commentError = null, commentsPosted = 1)

        compose.onNodeWithText("Nice").assertDoesNotExist()
    }
}
