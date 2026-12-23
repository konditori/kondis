package app.kondis.data.remote

import android.app.Application
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityEventClientTest {
    private val server = RealtimeTestServer()
    private val events = server.events
    private val screens = CoroutineScope(Dispatchers.Default)
    private val tickets get() = server.count("POST /api/v1/auth/activity-events-ticket")

    @After
    fun tearDown() {
        screens.cancel()
        server.close()
    }

    /** What a screen that listens to [events] has heard, by type. */
    private fun listen(events: Flow<RealtimeActivityEvent>): List<String> {
        val heard = CopyOnWriteArrayList<String>()
        screens.launch { events.collect { heard += it.type } }
        return heard
    }

    @Test
    fun `screens share one connection and hear only their own events`() {
        val feed = listen(events.observeStrength())
        val workout = listen(events.observeStrength())
        val activity = listen(events.observe("a"))
        server.await("the connection") {
            listOf(feed, workout, activity).all { it.size == 1 } && server.sockets.size == 1
        }
        // One that comes later learns that the connection is open.
        val other = listen(events.observe("b"))
        server.await("the late screen") { other.size == 1 }

        server.send("""{"type":"activity.like.updated","activity":{"id":"a","likeCount":1}}""")
        server.send("""{"type":"activity.updated","activity":{"id":"b"}}""")
        server.send("""{"type":"activity.created","activity":{"id":"a"}}""")
        server.send(workoutEvent)
        server.await("the events") { feed.size == 2 && workout.size == 2 && activity.size == 2 && other.size == 2 }

        assertEquals(listOf("connected", "strength-workout.updated"), feed)
        assertEquals(feed, workout)
        assertEquals(listOf("connected", "activity.like.updated"), activity)
        assertEquals(listOf("connected", "activity.updated"), other)
        assertEquals(1, server.sockets.size)
        assertEquals(1, tickets)
    }

    @Test
    fun `the connection closes in the background and is back with the app`() {
        val heard = listen(events.observeStrength())
        server.await("the connection") { heard.size == 1 && server.sockets.size == 1 }
        // A short trip to another app keeps it.
        server.show(false)
        server.settle(1_000)
        server.show(true)
        server.settle(100)
        assertEquals(1, server.sockets.size)

        server.show(false)
        server.await("the connection to close") { server.sockets.isEmpty() }
        server.settle(1_500)
        assertEquals(1, tickets)

        server.show(true)
        server.await("the connection") { heard.size == 2 }
        assertEquals(listOf("connected", "connected"), heard)
    }

    @Test
    fun `a connection the server closes is opened again`() {
        val heard = listen(events.observeStrength())
        server.await("the connection") { heard.size == 1 && server.sockets.size == 1 }
        server.sockets.single().close(1001, "Restarting")
        server.await("the connection") { heard.size == 2 && server.sockets.size == 1 }
    }

    @Test
    fun `an unreachable server is tried less and less often`() {
        server.down = true
        val heard = listen(events.observeStrength())
        server.await("an attempt") { tickets == 1 }
        val until = System.nanoTime() + 5_000_000_000
        server.await("five seconds") { System.nanoTime() > until }
        assertTrue("$tickets attempts", tickets in 2..4)
        assertEquals(emptyList<String>(), heard)
    }

    @Test
    fun `signing out closes the connection for good`() {
        val heard = listen(events.observeStrength())
        server.await("the connection") { heard.size == 1 }
        runBlocking { server.settings.setAccessToken(null) }
        server.await("the connection to close") { server.sockets.isEmpty() }
        server.settle(1_500)
        assertEquals(1, tickets)
        server.signIn()
        server.await("the connection") { heard.size == 2 }
    }

    @Test
    fun `another server never sees this server's session`() {
        val heard = listen(events.observeStrength())
        val tokens = CopyOnWriteArrayList<String?>()
        screens.launch { server.settings.settings.collect { tokens += it.accessToken } }
        server.await("the connection") { heard.size == 1 && tokens.lastOrNull() != null }
        MockWebServer().use { other ->
            other.start()
            runBlocking { server.settings.setServerUrl(other.url("/").toString()) }
            server.await("the connection to close") { server.sockets.isEmpty() }
            // Those that already listened to the settings hear that the session is gone, too.
            server.await("the session to go") { tokens.last() == null }
            server.settle(1_500)
            assertEquals(0, other.requestCount)

            runBlocking { server.settings.setSession("other-token", "user-2", "user") }
            // An earlier test's phone may still be closing down, and send a session of its own.
            val sent = mutableListOf<String?>()
            while ("Bearer other-token" !in sent) {
                sent += checkNotNull(other.takeRequest(10, TimeUnit.SECONDS)).headers["X-Kondis-Authorization"]
            }
            assertFalse("Bearer ${server.token}" in sent)
        }
    }

    @Test
    fun `a token without an account is not sent`() {
        MockWebServer().use { other ->
            other.start()
            runBlocking {
                server.settings.setServerUrl(other.url("/").toString())
                // As in the moment between the new address and the old session's removal.
                server.settings.setAccessToken("old-token")
            }
            listen(events.observeStrength())
            server.settle(1_500)
            assertEquals(0, other.requestCount)
        }
    }

    @Test
    fun `the wait between attempts doubles up to half a minute`() {
        fun longest(failures: Int) = List(500) { reconnectDelay(failures, Random(it)) }.max()

        fun shortest(failures: Int) = List(500) { reconnectDelay(failures, Random(it)) }.min()
        val expected = listOf(1, 2, 4, 8, 16, 30, 30)
        expected.forEachIndexed { failures, most ->
            assertTrue(longest(failures) <= most.seconds)
            assertTrue(longest(failures) > most.seconds * 0.95)
            assertTrue(shortest(failures) >= most.seconds / 2)
        }
        assertTrue(reconnectDelay(1_000_000) >= 15_000.milliseconds)
    }

    private companion object {
        val workoutEvent =
            """{"type":"strength-workout.updated","userId":"u","workout":{"id":"w","status":"active","revision":3}}"""
    }
}
