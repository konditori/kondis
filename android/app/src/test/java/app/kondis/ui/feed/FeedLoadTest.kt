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
}
