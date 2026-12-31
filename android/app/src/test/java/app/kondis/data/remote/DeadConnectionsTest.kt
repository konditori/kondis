package app.kondis.data.remote

import android.app.Application
import app.kondis.di.AppModule
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockResponseBody
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSink
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSystemClock
import java.io.IOException
import java.net.SocketTimeoutException
import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.ExecutionException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** The app's own client, against a server whose connections can go silent. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class DeadConnectionsTest {
    @get:Rule
    val timeout: Timeout = Timeout.seconds(60)

    /** The server's numbers of the connections it answered on. */
    private val connections: MutableSet<Int> = ConcurrentHashMap.newKeySet()

    /** On these it says nothing any more, until the test ends. */
    private val silent: MutableSet<Int> = ConcurrentHashMap.newKeySet()

    /** Requests for /together are answered when there are three of them, those for /later when a test says so. */
    private val together = CyclicBarrier(3)
    private val laterAsked = CountDownLatch(1)
    private val later = CountDownLatch(1)

    private val sockets = LinkedBlockingQueue<WebSocket>()
    private val server = MockWebServer()
    private var client = AppModule.provideHttpClient()

    /** Shares the connections, but gives up sooner than the app does. */
    private val hasty by lazy { client.newBuilder().readTimeout(2, TimeUnit.SECONDS).build() }

    @After
    fun tearDown() {
        later.countDown()
        client.dispatcher.cancelAll()
        server.close()
    }

    @Test
    fun `no dead connection is tried after the phone slept`() = afterSleep(Protocol.HTTP_1_1)

    @Test
    fun `no dead connection is tried after the phone slept, over HTTP 2`() = afterSleep(Protocol.H2_PRIOR_KNOWLEDGE)

    private fun afterSleep(protocol: Protocol) {
        start(protocol)
        openConnections()
        silent += connections
        ShadowSystemClock.simulateDeepSleep(Duration.ofHours(8))
        // As many as a page of photos: the first drops the connections, and no other may get hold of one before.
        List(20) { hasty.enqueue("/") }.forEach { assertEquals("ok", it.get()) }
    }

    @Test
    fun `one request at most waits for connections that died a moment ago`() = aMomentAgo(Protocol.HTTP_1_1)

    @Test
    fun `one request at most waits for a connection that died a moment ago, over HTTP 2`() =
        aMomentAgo(Protocol.H2_PRIOR_KNOWLEDGE)

    private fun aMomentAgo(protocol: Protocol) {
        start(protocol)
        openConnections()
        silent += connections
        assertThrows(SocketTimeoutException::class.java) { hasty.ask("/") }
        assertEquals("ok", hasty.ask("/"))
    }

    @Test
    fun `the connections are kept through a pause`() {
        start(Protocol.HTTP_1_1)
        openConnections()
        val opened = connections.toSet()
        repeat(3) {
            ShadowSystemClock.advanceBy(Duration.ofSeconds(299))
            assertEquals("ok", client.ask("/"))
        }
        assertEquals(opened, connections)
    }

    @Test
    fun `a server that is slow with one request keeps its other connections`() {
        start(Protocol.HTTP_1_1)
        openConnections()
        val opened = connections.toSet()
        val slow = hasty.enqueue("/later")
        laterAsked.await()
        ShadowSystemClock.advanceBy(Duration.ofSeconds(1))
        assertEquals("ok", client.ask("/"))
        assertThrows(ExecutionException::class.java) { slow.get() }
        assertEquals("ok", client.ask("/"))
        // Only the connection of the slow request is gone, which OkHttp itself closes.
        assertEquals(opened, connections)
        assertEquals(2, client.connectionPool.connectionCount())
    }

    @Test
    fun `a time-out drops the idle connections once`() {
        start(Protocol.HTTP_1_1)
        openConnections()
        val old = connections.toSet()
        assertThrows(SocketTimeoutException::class.java) { hasty.ask("/later") }
        repeat(5) { assertEquals("ok", client.ask("/")) }
        assertEquals(1, (connections - old).size)
    }

    @Test
    fun `the event stream, a slow request and half a photo go on when the idle connections are dropped`() {
        start(Protocol.HTTP_1_1)
        val messages = LinkedBlockingQueue<String>()
        val listener =
            object : WebSocketListener() {
                override fun onMessage(
                    webSocket: WebSocket,
                    text: String,
                ) {
                    messages += text
                }
            }
        val events = client.newWebSocket(request("/events"), listener)
        val socket = sockets.take()
        openConnections()
        dropWhileInUse()
        assertTrue(socket.send("news"))
        assertEquals("news", messages.take())
        events.cancel()
    }

    @Test
    fun `a slow request and half a photo go on over the HTTP 2 connection they share`() {
        start(Protocol.H2_PRIOR_KNOWLEDGE)
        assertEquals("ok", client.ask("/"))
        dropWhileInUse()
        assertEquals(1, connections.size)
    }

    private fun dropWhileInUse() {
        client.newCall(request("/photo")).execute().use { photo ->
            photo.body.source().require(HALF.length.toLong())
            val slow = client.enqueue("/later")
            laterAsked.await()
            ShadowSystemClock.simulateDeepSleep(Duration.ofHours(8))
            assertEquals("ok", client.ask("/"))
            later.countDown()
            assertEquals(HALF + HALF, photo.body.string())
            assertEquals("ok", slow.get())
        }
    }

    private fun start(protocol: Protocol) {
        client = client.newBuilder().protocols(listOf(protocol)).build()
        server.protocols = listOf(protocol)
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) = answer(request)
            }
        server.start()
    }

    private fun answer(request: RecordedRequest): MockResponse {
        if (request.connectionIndex in silent) later.await()
        when (request.url.encodedPath) {
            "/together" -> {
                together.await()
            }

            "/later" -> {
                laterAsked.countDown()
                later.await()
            }

            "/photo" -> {
                return MockResponse.Builder().body(HalfAtATime()).build()
            }

            "/events" -> {
                return MockResponse.Builder().webSocketUpgrade(Events()).build()
            }
        }
        connections += request.connectionIndex
        return MockResponse(body = "ok")
    }

    /** Leaves idle connections behind: three over HTTP 1.1, one over HTTP 2. */
    private fun openConnections() {
        if (client.protocols == listOf(Protocol.HTTP_1_1)) {
            List(3) { client.enqueue("/together") }.forEach { assertEquals("ok", it.get()) }
        } else {
            assertEquals("ok", client.ask("/"))
        }
    }

    private fun request(path: String) = Request.Builder().url(server.url(path)).build()

    private fun OkHttpClient.ask(path: String) = newCall(request(path)).execute().use { it.body.string() }

    private fun OkHttpClient.enqueue(path: String): CompletableFuture<String> {
        val answer = CompletableFuture<String>()
        newCall(request(path)).enqueue(
            object : Callback {
                override fun onResponse(
                    call: Call,
                    response: Response,
                ) {
                    try {
                        answer.complete(response.use { it.body.string() })
                    } catch (error: IOException) {
                        answer.completeExceptionally(error)
                    }
                }

                override fun onFailure(
                    call: Call,
                    e: IOException,
                ) {
                    answer.completeExceptionally(e)
                }
            },
        )
        return answer
    }

    private inner class HalfAtATime : MockResponseBody {
        override val contentLength = 2L * HALF.length

        override fun writeTo(sink: BufferedSink) {
            sink.writeUtf8(HALF)
            sink.flush()
            later.await()
            sink.writeUtf8(HALF)
        }
    }

    private inner class Events : WebSocketListener() {
        override fun onOpen(
            webSocket: WebSocket,
            response: Response,
        ) {
            sockets += webSocket
        }
    }

    private companion object {
        val HALF = "photo".repeat(4_000)
    }
}
