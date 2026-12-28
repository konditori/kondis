package app.kondis.data.remote

import android.annotation.SuppressLint
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.kondis.di.AppModule
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.net.SocketTimeoutException
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/**
 * The app's own client over Android's TLS. Closing a dead connection must not wait for an answer to that, which some
 * TLS libraries do. DeadConnectionsTest has the other cases.
 */
@RunWith(AndroidJUnit4::class)
class DeadConnectionsOnAndroidTest {
    /** The server's numbers of the connections it answered on. */
    private val connections: MutableSet<Int> = ConcurrentHashMap.newKeySet()

    /** On these it says nothing any more, until the test ends. */
    private val silent: MutableSet<Int> = ConcurrentHashMap.newKeySet()
    private val end = CountDownLatch(1)

    /** Requests for /together are answered when there are three of them. */
    private val together = CyclicBarrier(3)
    private val sockets = LinkedBlockingQueue<WebSocket>()
    private val messages = LinkedBlockingQueue<String>()
    private val server = MockWebServer()

    @After
    fun tearDown() {
        end.countDown()
        server.close()
    }

    @Test(timeout = 60_000)
    fun oneRequestAtMostWaitsForDeadConnections() {
        val client = start(Protocol.HTTP_1_1)
        val threads = Executors.newFixedThreadPool(3)
        threads.invokeAll(List(3) { Callable { client.ask("/together") } }).forEach { assertEquals("ok", it.get()) }
        threads.shutdown()
        assertEquals(3, connections.size)
        oneRequestWaits(client)
    }

    @Test(timeout = 60_000)
    fun oneRequestAtMostWaitsForADeadHttp2Connection() {
        val client = start(Protocol.HTTP_2, Protocol.HTTP_1_1)
        client.newCall(request("/")).execute().use { assertEquals(Protocol.HTTP_2, it.protocol) }
        oneRequestWaits(client)
    }

    private fun oneRequestWaits(client: OkHttpClient) {
        val events = client.newWebSocket(request("/events"), Listener())
        val socket = sockets.take()

        silent += connections
        val hasty = client.newBuilder().readTimeout(3, TimeUnit.SECONDS).build()
        assertThrows(SocketTimeoutException::class.java) { hasty.ask("/") }
        assertEquals("ok", hasty.ask("/"))

        // The event stream is still open.
        assertTrue(socket.send("news"))
        assertEquals("news", messages.take())
        events.cancel()
    }

    private fun start(vararg protocols: Protocol): OkHttpClient {
        val password = "password".toCharArray()
        val keys = KeyStore.getInstance("PKCS12").apply { load(Base64.decode(KEY, 0).inputStream(), password) }
        val keyManagers =
            KeyManagerFactory
                .getInstance(KeyManagerFactory.getDefaultAlgorithm())
                .apply { init(keys, password) }
                .keyManagers
        val context = SSLContext.getInstance("TLS").apply { init(keyManagers, arrayOf(TrustAll), null) }
        server.useHttps(context.socketFactory)
        server.protocols = protocols.toList()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) = answer(request)
            }
        server.start()
        return AppModule
            .provideHttpClient()
            .newBuilder()
            .sslSocketFactory(context.socketFactory, TrustAll)
            .hostnameVerifier { _, _ -> true }
            .build()
    }

    private fun answer(request: RecordedRequest): MockResponse {
        if (request.connectionIndex in silent) end.await()
        if (request.url.encodedPath == "/events") {
            return MockResponse.Builder().webSocketUpgrade(Listener(sockets)).build()
        }
        if (request.url.encodedPath == "/together") {
            together.await()
        }
        connections += request.connectionIndex
        return MockResponse(body = "ok")
    }

    private fun request(path: String) = Request.Builder().url(server.url(path)).build()

    private fun OkHttpClient.ask(path: String) = newCall(request(path)).execute().use { it.body.string() }

    private inner class Listener(
        private val opened: LinkedBlockingQueue<WebSocket>? = null,
    ) : WebSocketListener() {
        override fun onOpen(
            webSocket: WebSocket,
            response: Response,
        ) {
            opened?.put(webSocket)
        }

        override fun onMessage(
            webSocket: WebSocket,
            text: String,
        ) {
            messages += text
        }
    }

    /** For the server this test starts on the phone itself, which has a certificate nobody vouches for. */
    @SuppressLint("CustomX509TrustManager", "TrustAllX509TrustManager")
    private object TrustAll : X509TrustManager {
        override fun checkClientTrusted(
            chain: Array<X509Certificate>?,
            authType: String?,
        ) = Unit

        override fun checkServerTrusted(
            chain: Array<X509Certificate>?,
            authType: String?,
        ) = Unit

        override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
    }

    private companion object {
        /** A key and certificate for localhost, made for this test and used nowhere else. */
        const val KEY =
            "MIIDZAIBAzCCAx0GCSqGSIb3DQEHAaCCAw4EggMKMIIDBjCB2wYJKoZIhvcNAQcBoIHNBIHKMIHHMIHEBgsqhkiG9w0BDAoB" +
                "AqB3MHUwKQYKKoZIhvcNAQwBAzAbBBRT0SStzwE7HSu/7ncYlbDKBqag/gIDAMNQBEjYKGFPESSsFz41ztn5Y9e8ytI/taqR" +
                "lMO0aA6ms+6OwjLIIlz13ahGc92u98FT7swfJHSNccGZ2kcw1br54GuvUUfwSUKh1NMxPDAXBgkqhkiG9w0BCRQxCh4IAHQA" +
                "ZQBzAHQwIQYJKoZIhvcNAQkVMRQEElRpbWUgMTc5ODQyMDU1MjY2NTCCAiQGCSqGSIb3DQEHBqCCAhUwggIRAgEAMIICCgYJ" +
                "KoZIhvcNAQcBMCkGCiqGSIb3DQEMAQYwGwQUpuplZwOzDb/Kqgrzvqhj57H9//sCAwDDUICCAdDjXinO2IXRBcTvIabLyE/n" +
                "s+SDoS9K5NMkVQRRSwEKkdmofvLNycKfhwHNchiyAsfZTJRuZkM0lQCGmKKLsSH6Jh0WAijT209C+KHe52D1BW5x4CHFTdu9" +
                "AAdpoNRfK/tgq08mpMyARbMXXiscr+GAfcCVRy4mmv1aKuD+9L9mlXoObSjAPy/FFxNW5YtF4wy5PdiAZO5mmZsz+ZpMSY9x" +
                "kBUFTWn6RJ5FeAC+MKwTrhP9GZGmj9FAjikO+C9LkMI6DmwgPkJSYHT5+lEkF6+1JVO/vdsIQdwuAIxhb6cV5Wl+3eoRRchq" +
                "MAXm0dZjjAqGvGQPRRh+McTFkc7FbvAcNb+O+WGE3imYhFVkpMaVvoH/V8Q3+y/+tfojwPqpGFBlti56a7USA9R9maX8HMgL" +
                "Ismz0WdLZZQDyYn3hZr5Kf4cRCAlsFgou8lBJqEgeRJHXyLGTK/WwFx5rkWOpo95o4DozsdFTizAL0hQFOd7cBvSsL1u9k87" +
                "Nt88H1IIakF47y8jfxU9XZIlOGoryvNPib6jMUcufgMRbf65Mps5GevglCS0lUnjsCOd9CgYpP2jXkIu+KfitDP1Bb30T5Ya" +
                "dSJWJzKlhGpehm9BBWUKCTA+MCEwCQYFKw4DAhoFAAQU70XrDIaHfioQfB+A8rbWcwQNUWcEFNd6UJtgNSmLws5ixDabacy7" +
                "20TyAgMBhqA="
    }
}
