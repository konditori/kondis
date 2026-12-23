package app.kondis.ui.feed

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.data.CacheTestApp
import app.kondis.data.testActivity
import app.kondis.model.UnitSystem
import app.kondis.ui.theme.KondisTheme
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Scrolling the feed, from the screen down to the server. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-xxhdpi", application = Application::class)
class FeedPagingTest {
    @get:Rule
    val compose = createComposeRule()

    private val app = CacheTestApp()
    private val viewModels = ViewModelStore()
    private lateinit var feed: FeedViewModel

    @After
    fun tearDown() {
        compose.runOnIdle { viewModels.clear() }
        app.close()
    }

    private fun open() {
        feed = app.feedViewModel()
        viewModels.put("feed", feed)
        compose.setContent {
            val state by feed.state.collectAsStateWithLifecycle()
            KondisTheme {
                FeedScreen(
                    state = state,
                    units = UnitSystem.Metric,
                    onSearchChange = feed::setSearch,
                    onRefresh = feed::refresh,
                    onLoadMore = feed::loadMore,
                    onLike = feed::setLiked,
                    onSyncQueuedWorkouts = {},
                    onActivityClick = {},
                    onPeopleClick = {},
                )
            }
        }
    }

    private fun await(condition: () -> Boolean) = compose.waitUntil(20_000) { compose.runOnIdle(condition) }

    private fun awaitRows(count: Int) = await { feed.state.value.activities.size >= count }

    private fun scrollTo(row: Int) = compose.onNodeWithTag("activities-list").performScrollToIndex(row)

    /** Lets everything the feed starts by itself happen, for [millis]. */
    private fun rest(millis: Long) {
        val until = System.nanoTime() + millis * 1_000_000
        while (System.nanoTime() < until) {
            compose.mainClock.advanceTimeBy(50)
            compose.waitForIdle()
            Thread.sleep(5)
        }
    }

    private val pages get() = app.paths("GET /api/v1/feed").size

    @Test
    fun `scrolling reaches the oldest activity, and resting on the way loads no more`() {
        app.activities = List(330) { testActivity(it) }
        open()
        awaitRows(20)
        while (feed.state.value.activities.size < 330) {
            val shown = feed.state.value.activities.size
            scrollTo(shown - 1)
            awaitRows(shown + 1)
            if (shown == 300) {
                rest(1_000)
                assertTrue("$pages pages for ${feed.state.value.activities.size} rows", pages <= 17)
            }
        }
        compose.onNodeWithTag("activities-list").performScrollToNode(hasTestTag("activity-card-activity-0329"))
        assertEquals(17, pages)
        assertEquals(app.activities, feed.state.value.activities)
    }

    @Test
    fun `without a connection the feed scrolls through everything cached`() {
        app.activities = List(130) { testActivity(it) }
        val cursor = generateSequence(20) { (it + 20).takeIf { next -> next < 130 } }
        runBlocking {
            app.repository.refresh()
            cursor.forEach { app.repository.loadMore(it.toString()) }
        }
        app.down = true
        open()
        awaitRows(40)
        assertEquals(40, feed.state.value.activities.size)
        while (feed.state.value.activities.size < 130) {
            val shown = feed.state.value.activities.size
            scrollTo(shown - 1)
            awaitRows(shown + 1)
        }
        assertEquals(app.activities, feed.state.value.activities)
    }

    @Test
    fun `a page that fails is not asked for over and over`() {
        app.activities = List(60) { testActivity(it) }
        open()
        awaitRows(20)
        rest(500)
        val before = pages
        app.down = true
        scrollTo(feed.state.value.activities.size - 1)
        await { pages > before }
        rest(1_500)
        assertTrue("${pages - before} requests", pages - before <= 2)
    }
}
