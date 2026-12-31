package app.kondis.ui.feed

import android.app.Application
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTouchInput
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.data.CacheTestApp
import app.kondis.data.testActivity
import app.kondis.model.UnitSystem
import app.kondis.ui.theme.KondisTheme
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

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
    fun `a search goes on loading when a page of the feed before it comes late`() {
        app.activities = List(200) { testActivity(it) }
        open()
        awaitRows(20)
        val gate = CountDownLatch(1)
        app.beforeSending = { if (pages == 2) gate.await(20, TimeUnit.SECONDS) }
        scrollTo(19)
        await { pages == 2 }
        feed.setSearch("Run 1")
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
        val matches = app.activities.filter { "Run 1" in it.name.orEmpty() }
        await { feed.state.value.total == matches.size }
        scrollTo(feed.state.value.activities.size - 1)
        rest(300)
        assertEquals(3, pages)

        gate.countDown()
        await { pages >= 4 }
        awaitRows(21)
        val shown =
            feed.state.value.activities
                .map { it.id }
        assertEquals(matches.map { it.id }.take(shown.size), shown)
    }

    /** Scrolls down until the feed's row [index] comes into view, as the last one or the one above it. */
    private fun reveal(index: Int) {
        val card = hasTestTag("activity-card-activity-%04d".format(index))
        var top = index - 10
        while (compose.onAllNodes(card).fetchSemanticsNodes().isEmpty()) scrollTo(++top)
    }

    private fun drag(distance: Float) =
        compose.onNodeWithTag("activities-list").performTouchInput {
            down(center)
            repeat(4) { moveBy(Offset(0f, distance / 4)) }
            up()
        }

    /** The reader stops with the last three rows in view, then two, then one, while the server is down. */
    private fun restAfterFailedPage(points: Int) {
        app.activities = List(400) { testActivity(it, points) }
        open()
        awaitRows(20)
        rest(500)
        app.down = true
        val last = feed.state.value.activities.size - 1
        for (below in 2 downTo 0) {
            reveal(last - below)
            await { feed.state.value.pageFailed }
            rest(300)
            val before = pages
            rest(1_500)
            assertEquals("with $below rows below", before, pages)
        }
    }

    @Test
    fun `a page that fails is not asked for over and over`() = restAfterFailedPage(points = 0)

    @Test
    fun `a page that fails is not asked for over and over below cards with maps`() = restAfterFailedPage(points = 50)

    @Test
    fun `after a page that fails each scroll asks once, until it works`() {
        app.activities = List(400) { testActivity(it) }
        open()
        awaitRows(20)
        rest(500)
        app.down = true
        val shown = feed.state.value.activities.size
        scrollTo(shown - 1)
        await { feed.state.value.pageFailed }
        rest(300)
        repeat(3) { round ->
            val before = pages
            drag(if (round % 2 == 0) 200f else -200f)
            rest(1_000)
            assertEquals("scroll $round", before + 1, pages)
        }
        app.down = false
        drag(-200f)
        awaitRows(shown + 20)
        assertFalse(feed.state.value.pageFailed)
    }

    @Test
    fun `a refresh that works makes the feed load by itself again`() {
        app.activities = List(400) { testActivity(it) }
        open()
        awaitRows(20)
        rest(500)
        app.down = true
        scrollTo(feed.state.value.activities.size - 1)
        await { feed.state.value.pageFailed }
        compose.runOnIdle { feed.refresh() }
        await { !feed.state.value.refreshing && feed.state.value.errorMessage != null }
        assertTrue("a refresh that fails changes nothing", feed.state.value.pageFailed)

        app.down = false
        compose.runOnIdle { feed.refresh() }
        await { !feed.state.value.pageFailed }
        rest(500)
        val shown = feed.state.value.activities.size
        scrollTo(shown - 1)
        awaitRows(shown + 1)
    }
}
