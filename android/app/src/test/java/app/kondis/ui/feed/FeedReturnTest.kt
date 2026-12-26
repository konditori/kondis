package app.kondis.ui.feed

import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.Dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.kondis.data.CacheTestApp
import app.kondis.data.testActivity
import app.kondis.model.UnitSystem
import app.kondis.ui.theme.KondisTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** The feed when the app comes back from the background with its process alive. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-xxhdpi", application = Application::class)
class FeedReturnTest {
    @get:Rule
    val compose = createComposeRule()

    /** Everything there will be. At first the server does not have the newest ten yet. */
    private val all = List(120) { testActivity(it) }
    private val app = CacheTestApp(all.drop(10))
    private val viewModels = ViewModelStore()
    private val background = CoroutineScope(Dispatchers.Default)
    private val screen =
        object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
    private var onScreen by mutableStateOf(true)
    private var viewerId by mutableStateOf("user-1")
    private lateinit var feed: FeedViewModel
    private val state get() = feed.state.value
    private val shown get() = state.activities.map { it.id }
    private val pages get() = app.paths("GET /api/v1/feed").size

    @After
    fun tearDown() {
        background.cancel()
        compose.runOnIdle { viewModels.clear() }
        app.close()
    }

    private fun open() {
        screen.lifecycle.currentState = Lifecycle.State.RESUMED
        feed = app.feedViewModel()
        viewModels.put("feed", feed)
        compose.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides screen) {
                KondisTheme {
                    if (onScreen) FeedRoute(UnitSystem.Metric, viewerId, {}, {}, viewModel = feed)
                }
            }
        }
        await { state.activities.size >= 20 && !state.refreshing && !state.loadingMore }
        rest()
    }

    private fun await(condition: () -> Boolean) = compose.waitUntil(20_000) { compose.runOnIdle(condition) }

    /** Lets everything the feed starts by itself happen. */
    private fun rest() {
        val until = System.nanoTime() + 500_000_000
        while (System.nanoTime() < until) {
            compose.mainClock.advanceTimeBy(50)
            compose.waitForIdle()
            Thread.sleep(5)
        }
    }

    /** Leaves the app, comes back after [seconds], and checks that this asks the server for [loads] pages of the feed. */
    private fun away(
        seconds: Long,
        loads: Int,
    ) = expectLoads(loads, "after $seconds s") {
        compose.runOnIdle { screen.lifecycle.currentState = Lifecycle.State.CREATED }
        ShadowSystemClock.advanceBy(Duration.ofSeconds(seconds))
        compose.runOnIdle { screen.lifecycle.currentState = Lifecycle.State.RESUMED }
    }

    private fun expectLoads(
        loads: Int,
        message: String,
        action: () -> Unit,
    ) {
        val before = pages
        action()
        // However slow the machine is; the rest shows that no more come.
        await { pages - before >= loads }
        rest()
        assertEquals(message, loads, pages - before)
    }

    private fun scrollTo(row: Int) {
        compose.onNodeWithTag("activities-list").performScrollToIndex(row)
        rest()
    }

    /** Where the card of the [index]th activity is, or null when it is out of sight. */
    private fun top(index: Int): Dp? {
        val tag = "activity-card-${all[index].id}"
        if (compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isEmpty()) return null
        return compose.onNodeWithTag(tag).getBoundsInRoot().top
    }

    private fun loadPages(count: Int) {
        while (state.activities.size < count * 20) {
            val before = state.activities.size
            scrollTo(before - 1)
            await { state.activities.size > before && !state.loadingMore }
        }
    }

    @Test
    fun `the feed is loaded again when it is over a minute old`() {
        open()
        away(10, loads = 0)
        away(120, loads = 1)
        away(0, loads = 0)
        away(8 * 3600, loads = 1)
        repeat(5) { away(5, loads = 0) }
    }

    @Test
    fun `it is loaded on coming back from another screen, too`() {
        open()
        for ((seconds, expected) in listOf(10L to 0, 120L to 1)) {
            expectLoads(expected, "after $seconds s") {
                compose.runOnIdle { onScreen = false }
                ShadowSystemClock.advanceBy(Duration.ofSeconds(seconds))
                compose.runOnIdle { onScreen = true }
            }
        }
    }

    @Test
    fun `new cards show at the start of the feed`() {
        open()
        val start = top(10)
        assertNotNull(start)
        app.activities = all.drop(8)
        away(3600, loads = 1)
        await { shown.first() == all[8].id }
        rest()
        assertEquals(all.subList(8, 28).map { it.id }, shown)
        assertEquals(start, top(8))
    }

    @Test
    fun `a reader some cards down keeps their place`() {
        open()
        scrollTo(5)
        val place = top(15)
        assertNotNull(place)
        app.activities = all.drop(8)
        away(3600, loads = 1)
        await { shown.first() == all[8].id }
        rest()
        assertEquals(place, top(15))
    }

    @Test
    fun `a reader far down keeps their place, and finds the new cards at the start`() {
        open()
        loadPages(3)
        scrollTo(45)
        val place = top(55)
        val before = shown
        assertNotNull(place)
        app.activities = all.drop(8)
        away(3600, loads = 0)
        assertEquals(before, shown)
        assertEquals(place, top(55))

        scrollTo(0)
        await { shown.first() == all[8].id }
        rest()
        away(3600, loads = 1)
    }

    @Test
    fun `scrolling away while the feed is loaded keeps the place`() {
        open()
        loadPages(3)
        scrollTo(0)
        val gate = CountDownLatch(1)
        app.beforeSending = { path -> if (path == "/api/v1/feed") gate.await(20, TimeUnit.SECONDS) }
        app.activities = all.drop(8)
        away(3600, loads = 1)
        scrollTo(45)
        val before = shown
        val place = top(55)
        assertNotNull(place)
        gate.countDown()
        rest()
        assertEquals(before, shown)
        assertEquals(place, top(55))
    }

    @Test
    fun `it shows no spinner and no error, and the cards stay`() {
        open()
        val states = Collections.synchronizedList(mutableListOf<FeedUiState>())
        background.launch { feed.state.collect { states += it } }
        app.down = true
        away(3600, loads = 1)
        // Tried again the next time.
        away(5, loads = 1)
        app.down = false
        app.activities = all.drop(8)
        away(5, loads = 1)
        await { shown.first() == all[8].id }
        synchronized(states) {
            assertFalse(states.any { it.refreshing || it.errorMessage != null || it.activities.size < 20 })
        }
    }

    @Test
    fun `an error from before goes away on coming back`() {
        open()
        app.down = true
        compose.runOnIdle { feed.refresh() }
        await { state.errorMessage != null && !state.refreshing }
        app.down = false
        away(5, loads = 1)
        await { state.errorMessage == null }
    }

    @Test
    fun `pulling meanwhile asks the server again`() {
        open()
        val gate = CountDownLatch(1)
        app.beforeSending = { path -> if (path == "/api/v1/feed") gate.await(20, TimeUnit.SECONDS) }
        away(3600, loads = 1)
        app.activities = all.drop(8)
        compose.runOnIdle { feed.refresh() }
        await { state.refreshing }
        gate.countDown()
        await { !state.refreshing }
        await { shown.first() == all[8].id }
    }

    @Test
    fun `a search is left alone`() {
        open()
        compose.runOnIdle { feed.setSearch("Run 2") }
        await { state.total == 10 && !state.refreshing }
        rest()
        val before = shown
        away(3600, loads = 0)
        assertEquals(before, shown)
    }

    @Test
    fun `another account gets its own feed`() {
        open()
        compose.runOnIdle { onScreen = false }
        runBlocking { app.settings.setSession("token-2", "user-2", "user") }
        app.activities = all.drop(60)
        compose.runOnIdle {
            viewerId = "user-2"
            onScreen = true
        }
        val expected = all.subList(60, 80).map { it.id }
        await { shown.take(20) == expected && !state.refreshing }
    }
}
