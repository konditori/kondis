package app.kondis.ui.feed

import android.app.Application
import android.os.Looper
import androidx.lifecycle.ViewModelStore
import app.kondis.data.CacheTestApp
import app.kondis.data.testActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** When the feed asks the server. The main thread's clock only moves when a test moves it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class FeedLoadTest {
    private val app = CacheTestApp(List(3) { testActivity(it) })
    private val viewModels = ViewModelStore()
    private val screen = CoroutineScope(Dispatchers.Main)
    private val main = shadowOf(Looper.getMainLooper())
    private lateinit var feed: FeedViewModel

    @After
    fun tearDown() {
        screen.cancel()
        viewModels.clear()
        app.close()
    }

    private fun open() {
        feed = app.feedViewModel()
        viewModels.put("feed", feed)
        screen.launch { feed.state.collect {} }
    }

    /** Waits for the server's answer, without moving the main thread's clock. */
    private fun awaitTotal(total: Int) {
        val until = System.nanoTime() + 10_000_000_000
        while (feed.state.value.total != total || feed.state.value.refreshing) {
            check(System.nanoTime() < until) { "Waited too long for $total activities; requests: ${app.requests}" }
            main.idle()
            Thread.sleep(5)
        }
    }

    private val pages get() = app.paths("GET /api/v1/feed").size

    @Test
    fun `typing asks the server once, after a pause`() {
        open()
        awaitTotal(3)
        for (typed in listOf("R", "Run", "Run 2")) {
            feed.setSearch(typed)
            main.idleFor(Duration.ofMillis(300))
        }
        assertEquals("while typing", 1, pages)
        main.idleFor(Duration.ofMillis(50))
        awaitTotal(1)
        main.idleFor(Duration.ofSeconds(2))
        assertEquals(2, pages)
    }

    /** Starts a refresh whose answer waits until the returned latch opens. */
    private fun holdRefresh(): CountDownLatch {
        val gate = CountDownLatch(1)
        app.beforeSending = { path -> if (path == "/api/v1/feed") gate.await(20, TimeUnit.SECONDS) }
        return gate
    }

    private fun awaitPages(count: Int) {
        val until = System.nanoTime() + 10_000_000_000
        while (pages < count) {
            check(System.nanoTime() < until) { "Waited too long for request $count; requests: ${app.requests}" }
            main.idle()
            Thread.sleep(5)
        }
    }

    @Test
    fun `a search typed while a refresh is running reaches the server`() {
        open()
        awaitTotal(3)
        val gate = holdRefresh()
        feed.refresh()
        awaitPages(2)
        feed.setSearch("Run 2")
        main.idleFor(Duration.ofSeconds(2))
        gate.countDown()
        awaitTotal(1)
        assertEquals(3, pages)
    }

    @Test
    fun `a search typed while the first load is running reaches the server`() {
        val gate = holdRefresh()
        open()
        awaitPages(1)
        feed.setSearch("Run")
        main.idleFor(Duration.ofSeconds(1))
        feed.setSearch("Run 2")
        main.idleFor(Duration.ofSeconds(1))
        gate.countDown()
        awaitTotal(1)
        main.idleFor(Duration.ofSeconds(2))
        assertEquals(2, pages)
    }

    @Test
    fun `a search cleared while a refresh is running ends on the whole feed`() {
        open()
        awaitTotal(3)
        val gate = holdRefresh()
        feed.refresh()
        awaitPages(2)
        feed.setSearch("Run 2")
        main.idleFor(Duration.ofSeconds(1))
        feed.setSearch("")
        main.idleFor(Duration.ofSeconds(1))
        gate.countDown()
        awaitPages(3)
        awaitTotal(3)
        main.idleFor(Duration.ofSeconds(2))
        assertEquals(3, pages)
    }

    @Test
    fun `a search typed while a failing refresh is running reaches the server`() {
        open()
        awaitTotal(3)
        val gate = holdRefresh()
        app.down = true
        feed.refresh()
        awaitPages(2)
        feed.setSearch("Run 2")
        main.idleFor(Duration.ofSeconds(1))
        app.down = false
        gate.countDown()
        awaitTotal(1)
        assertEquals(3, pages)
    }

    /** Runs the main thread until [condition] holds, or for [millis] when it does not. */
    private fun runUntil(
        millis: Long = 10_000,
        condition: () -> Boolean = { false },
    ): Boolean {
        val until = System.nanoTime() + millis * 1_000_000
        while (!condition()) {
            if (System.nanoTime() > until) return false
            main.idle()
            Thread.sleep(5)
        }
        return true
    }

    @Test
    fun `a page that comes after another search was typed does not count for it`() {
        app.activities = List(200) { testActivity(it) }
        open()
        awaitTotal(200)
        val gate = CountDownLatch(1)
        val asked = AtomicInteger()
        app.beforeSending = { path ->
            if (path == "/api/v1/feed" && asked.getAndIncrement() == 0) gate.await(20, TimeUnit.SECONDS)
        }
        feed.loadMore()
        awaitPages(2)
        feed.setSearch("Run 1")
        main.idleFor(Duration.ofSeconds(1))
        val matches = app.activities.filter { "Run 1" in it.name.orEmpty() }
        awaitTotal(matches.size)
        gate.countDown()
        assertTrue(runUntil { !feed.state.value.loadingMore })
        assertEquals(matches.size, feed.state.value.total)
        assertEquals("20", feed.state.value.nextCursor)

        while (feed.state.value.nextCursor != null) {
            val cursor = feed.state.value.nextCursor
            feed.loadMore()
            assertTrue(runUntil { feed.state.value.nextCursor != cursor || feed.state.value.moreCached })
        }
        while (runUntil(millis = 300) { feed.state.value.moreCached }) feed.loadMore()
        assertEquals(
            matches.map { it.id },
            feed.state.value.activities
                .map { it.id },
        )
    }

    @Test
    fun `a page that loads while the feed is loaded again leaves no gap`() {
        val all = List(80) { testActivity(it) }
        app.activities = all.drop(5)
        open()
        feed.setNearTop(true, "user-1")
        awaitTotal(75)

        // The server answers the first page first, with five new activities. The page under way was asked for before
        // those, so it starts five below the end of the new first page.
        val firstMayCome = CountDownLatch(1)
        val nextMayCome = CountDownLatch(1)
        val asked = AtomicInteger()
        app.beforeSending = { path ->
            if (path == "/api/v1/feed") {
                val gate = if (asked.getAndIncrement() == 0) firstMayCome else nextMayCome
                gate.await(20, TimeUnit.SECONDS)
            }
        }
        app.activities = all
        ShadowSystemClock.advanceBy(Duration.ofMinutes(5))
        feed.setNearTop(true, "user-1")
        awaitPages(2)
        app.activities = all.drop(5)
        feed.loadMore()
        awaitPages(3)
        firstMayCome.countDown()
        runUntil(millis = 500)
        nextMayCome.countDown()

        assertTrue(runUntil { !feed.state.value.loadingMore && feed.state.value.activities.size == 40 })
        assertEquals(all.subList(5, 45), feed.state.value.activities)
    }
}
