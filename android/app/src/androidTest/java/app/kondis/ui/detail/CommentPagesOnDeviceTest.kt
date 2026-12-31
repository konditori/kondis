package app.kondis.ui.detail

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import app.kondis.model.ActivityDetail
import app.kondis.model.Comment
import app.kondis.model.SocialUser
import app.kondis.model.UnitSystem
import app.kondis.ui.theme.KondisTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** An activity's comments on a real screen with real touches: swiping on brings the pages after the first. */
class CommentPagesOnDeviceTest {
    @get:Rule
    val compose = createComposeRule()

    private val comments =
        List(COUNT) { Comment("c${it + 1}", "Comment ${it + 1}", "", "", SocialUser("user-2", "Ada", "Test")) }
    private var state by mutableStateOf(DetailUiState(activity = activity()))

    /** How many comments were on the list each time it asked for more. */
    private val asked = mutableListOf<Int>()

    private val list get() = compose.onNode(hasScrollToIndexAction())

    @Test
    fun swipingBringsEveryCommentAndATapTriesAFailedPageAgain() {
        show(PAGE)
        compose.setContent {
            KondisTheme {
                Box(Modifier.fillMaxSize()) {
                    ActivityDiscussionScreen(
                        state = state,
                        units = UnitSystem.Metric,
                        onBack = {},
                        onRefresh = {},
                        onLoadMore = ::loadMore,
                        onComment = {},
                        onLoadImage = { _, _ -> null },
                    )
                }
            }
        }
        compose.waitForIdle()
        assertEquals("pages asked for before a touch", emptyList<Int>(), asked)

        swipeTo(FAILED)
        compose.waitForIdle()
        assertEquals(listOf(PAGE, PAGE * 2), asked)

        compose.onNodeWithText(FAILED).performClick()
        swipeTo("Comment $COUNT")
        compose.onNodeWithText("Comment $COUNT").assertIsDisplayed()
        assertEquals(listOf(PAGE, PAGE * 2, PAGE * 2, PAGE * 3), asked)
    }

    /** Brings the next page, but not the second time. */
    private fun loadMore() {
        asked += state.comments.size
        if (asked.size == 2) {
            state = state.copy(moreCommentsFailed = true)
        } else {
            show(state.comments.size + PAGE)
        }
    }

    private fun show(count: Int) {
        val shown = comments.take(count)
        val cursor = shown.last().id.takeIf { shown.size < COUNT }
        state = state.copy(comments = shown, commentsCursor = cursor, moreCommentsFailed = false)
    }

    private fun swipeTo(text: String) {
        var swipes = 0
        while (compose.onAllNodesWithText(text).fetchSemanticsNodes().isEmpty()) {
            assertTrue("$text did not appear", swipes++ < 60)
            list.performTouchInput { swipeUp(durationMillis = 400) }
        }
    }

    private fun activity() =
        ActivityDetail(
            id = "a",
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
            commentCount = COUNT,
        )

    private companion object {
        const val PAGE = 50
        const val COUNT = 170
        const val FAILED = "Could not load more. Try again"
    }
}
