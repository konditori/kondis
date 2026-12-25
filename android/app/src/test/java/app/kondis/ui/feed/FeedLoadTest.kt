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
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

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
    fun `the first load does not wait for a pause in typing`() {
        open()
        awaitTotal(3)
        assertEquals(1, pages)
    }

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
        main.idleFor(Duration.ofSeconds(1))
        awaitTotal(3)
        main.idleFor(Duration.ofSeconds(2))
        assertEquals(3, feed.state.value.activities.size)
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
}
