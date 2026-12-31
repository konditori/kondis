package app.kondis.data

import android.app.Application
import android.os.Looper
import androidx.lifecycle.ViewModelStore
import app.kondis.model.Activity
import app.kondis.model.ActivityDetail
import app.kondis.ui.feed.FeedViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** What a like shows while the server has not answered it yet, and after. The server counts seven with it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityLikeTest {
    private val app = CacheTestApp()
    private val scope = CoroutineScope(Dispatchers.IO)
    private val viewModels = ViewModelStore()
    private val activity = testActivity(0).copy(likeCount = 3)

    /** The heart and count of the feed's card and of the activity's page, as they were shown one after another. */
    private val card = CopyOnWriteArrayList<Pair<Boolean, Int>>()
    private val page = CopyOnWriteArrayList<Pair<Boolean, Int>>()

    /** Holds the server's answer to a like while it is not open. */
    @Volatile
    private var gate = CountDownLatch(0)

    @Before
    fun setUp() {
        app.beforeSending = { path -> if (path.endsWith("/like")) gate.await(20, TimeUnit.SECONDS) }
        serve(activity)
        runBlocking {
            app.repository.refresh()
            app.repository.refreshDetail(activity.id)
        }
        scope.launch {
            app.repository.activities("", MutableStateFlow(40)).collect { cached ->
                cached.activities.singleOrNull()?.let { show(card, it.viewerLiked to it.likeCount) }
            }
        }
        scope.launch {
            app.repository.detail(activity.id).collect { detail ->
                detail?.let { show(page, it.viewerLiked to it.likeCount) }
            }
        }
        await("the first like count") { card.isNotEmpty() && page.isNotEmpty() }
    }

    @After
    fun tearDown() {
        gate.countDown()
        scope.cancel()
        viewModels.clear()
        app.close()
    }

    @Test
    fun `a like shows at once, and the server's count when it answers`() {
        val like = hold { setLiked(true) }
        awaitShown(true to 4)
        assertEquals("Only an answer is stored", false to 3, stored())

        gate.countDown()
        assertNull(failure(like))
        awaitShown(true to 7)
        assertEquals(true to 7, stored())
        // Not back to the old heart in between.
        assertEquals(listOf(false to 3, true to 4, true to 7), card)
        assertEquals(listOf(false to 3, true to 4, true to 7), page)
    }

    @Test
    fun `an unlike shows at once too`() {
        like()
        hold { setLiked(false) }
        awaitShown(false to 6)
    }

    @Test
    fun `a like the server refuses is undone`() {
        app.down = true
        val like = hold { setLiked(true) }
        awaitShown(true to 4)

        gate.countDown()
        assertTrue(failure(like) is retrofit2.HttpException)
        awaitShown(false to 3)
        assertEquals(false to 3, stored())
    }

    @Test
    fun `a like while offline is undone`() {
        app.server.close()
        assertTrue(failure(setLiked(true)) is IOException)
        awaitShown(false to 3)
        assertEquals(false to 3, stored())
    }

    @Test
    fun `what came while the like was out is what shows when it fails`() {
        app.down = true
        val like = hold { setLiked(true) }
        app.down = false
        serve(activity.copy(likeCount = 5))
        runBlocking {
            app.repository.refresh()
            app.repository.refreshDetail(activity.id)
            app.repository.applyLikeCount(activity.id, 9)
        }
        awaitShown(true to 4)

        gate.countDown()
        failure(like)
        awaitShown(false to 9)
    }

    @Test
    fun `neither a refresh nor the like's own event while it is out leaves a wrong count`() {
        val like = hold { setLiked(true) }
        runBlocking { app.repository.applyLikeCount(activity.id, 7) }
        awaitShown(true to 4)
        serve(activity.copy(viewerLiked = true, likeCount = 7))
        runBlocking {
            app.repository.refresh()
            app.repository.refreshDetail(activity.id)
        }
        awaitShown(true to 4)

        gate.countDown()
        failure(like)
        awaitShown(true to 7)
        assertTrue("The count went $card and $page", (card + page).none { it.second == 8 })
    }

    @Test
    fun `a second tap while the like is out does nothing, and one after it does`() {
        val like = hold { setLiked(true) }
        assertNull(failure(setLiked(false)))
        assertNull(failure(setLiked(true)))
        awaitShown(true to 4)
        gate.countDown()
        failure(like)
        awaitShown(true to 7)
        assertEquals(1, requests())

        assertNull(failure(setLiked(false)))
        awaitShown(false to 6)
        assertEquals(2, requests())
    }

    @Test
    fun `a failed like can be tried again`() {
        app.down = true
        failure(setLiked(true))
        app.down = false
        like()
    }

    @Test
    fun `a like arrives although its screen closed`() {
        val like = hold { setLiked(true) }
        like.cancel()
        gate.countDown()
        awaitShown(true to 7)
    }

    @Test
    fun `the feed says why a like failed`() {
        val feed: FeedViewModel = app.feedViewModel().also { viewModels.put("feed", it) }
        val screen = CoroutineScope(Dispatchers.Main)
        screen.launch { feed.state.collect {} }
        await("the feed") { feed.state.value.total != null && !feed.state.value.refreshing }

        fun shown() =
            feed.state.value.activities
                .single()
                .let { it.viewerLiked to it.likeCount }

        app.down = true
        gate = CountDownLatch(1)
        feed.setLiked(activity.id, true)
        await("the heart") { shown() == true to 4 }
        assertNull(feed.state.value.errorMessage)
        gate.countDown()
        await("the reason") {
            feed.state.value.errorMessage
                ?.reason
                ?.startsWith("HTTP 503") == true && shown() == false to 3
        }
        screen.cancel()
    }

    private fun setLiked(liked: Boolean): Deferred<Throwable?> =
        scope.async { runCatching { app.repository.setLiked(activity.id, liked) }.exceptionOrNull() }

    private fun like() {
        assertNull(failure(setLiked(true)))
        awaitShown(true to 7)
    }

    private fun failure(like: Deferred<Throwable?>): Throwable? {
        await("the answer to a like") { like.isCompleted }
        return runBlocking { like.await() }
    }

    /** Runs [tap], and returns once the server has its request, which it holds until the gate opens. */
    private fun <T> hold(tap: () -> T): T {
        gate = CountDownLatch(1)
        val before = requests()
        return tap().also { await("the request") { requests() > before } }
    }

    private fun requests() = synchronized(app.requests) { app.requests.count { it.endsWith("/like") } }

    private fun awaitShown(like: Pair<Boolean, Int>) =
        await("$like, not $card and $page") { card.last() == like && page.last() == like }

    private fun await(
        what: String,
        condition: () -> Boolean,
    ) {
        val until = System.nanoTime() + 15_000_000_000
        while (!condition()) {
            check(System.nanoTime() < until) { "Waited too long for $what" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(2)
        }
    }

    private fun show(
        shown: MutableList<Pair<Boolean, Int>>,
        like: Pair<Boolean, Int>,
    ) {
        if (shown.lastOrNull() != like) shown += like
    }

    private fun stored(): Pair<Boolean, Int> =
        runBlocking { app.dao.activity(app.accountKey, activity.id)!!.payload }
            .let { app.json.decodeFromString(Activity.serializer(), it) }
            .let { it.viewerLiked to it.likeCount }

    private fun serve(activity: Activity) {
        app.activities = listOf(activity)
        app.detail =
            ActivityDetail(
                id = activity.id,
                sport = activity.sport,
                name = activity.name,
                description = null,
                excludeFromRankings = false,
                startedAt = activity.startedAt,
                timezoneOffsetMinutes = activity.timezoneOffsetMinutes,
                metrics = null,
                createdAt = activity.createdAt,
                updatedAt = activity.updatedAt,
                track = null,
                analysis = null,
                bestEfforts = null,
                matchedRouteCount = null,
                likeCount = activity.likeCount,
                viewerLiked = activity.viewerLiked,
            )
    }
}
