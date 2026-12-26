package app.kondis.data.remote

import app.kondis.di.AppModule
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import okhttp3.Response
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class KondisApiFactoryTest {
    @Test
    fun `everything the app asks for as it opens is on its way at once`() {
        val requests = 8
        val arrived = CountDownLatch(requests)
        MockWebServer().use { server ->
            server.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        arrived.countDown()
                        // The first is answered once the last is there.
                        return MockResponse(code = if (arrived.await(10, TimeUnit.SECONDS)) 200 else 504)
                    }
                }
            server.start()
            val client = AppModule.provideHttpClient()
            val codes = LinkedBlockingQueue<Int>()
            repeat(requests) {
                client.newCall(Request(server.url("/"))).enqueue(
                    object : Callback {
                        override fun onFailure(
                            call: Call,
                            e: IOException,
                        ) {
                            codes += 0
                        }

                        override fun onResponse(
                            call: Call,
                            response: Response,
                        ) = response.use { codes += it.code }
                    },
                )
            }
            assertEquals(List(requests) { 200 }, List(requests) { codes.poll(20, TimeUnit.SECONDS) })
        }
    }

    @Test
    fun `URL validation rejects API paths`() {
        assertThrows(IllegalArgumentException::class.java) {
            KondisApiFactory.normalizeBaseUrl("http://kondis.example/api/v1")
        }
        assertThrows(IllegalArgumentException::class.java) {
            KondisApiFactory.normalizeBaseUrl("https://kondis.example/api/v1")
        }
    }

    @Test
    fun `a host and port without a scheme assumes https and keeps the port`() {
        assertEquals("https://kondis.example.com:8443", KondisApiFactory.normalizeBaseUrl("kondis.example.com:8443"))
        assertEquals("https://localhost:2293", KondisApiFactory.normalizeBaseUrl("localhost:2293"))
    }

    @Test
    fun `an IP address without a scheme assumes https rather than reading the IP as a scheme`() {
        assertEquals("https://192.168.1.10:2293", KondisApiFactory.normalizeBaseUrl("192.168.1.10:2293"))
        assertEquals("https://192.168.1.10", KondisApiFactory.normalizeBaseUrl("192.168.1.10"))
        assertEquals("https://[::1]:2293", KondisApiFactory.normalizeBaseUrl("[::1]:2293"))
    }

    @Test
    fun `an explicit scheme is kept as typed`() {
        assertEquals("http://192.168.1.10:2293", KondisApiFactory.normalizeBaseUrl("http://192.168.1.10:2293"))
        assertEquals("http://kondis.example.com", KondisApiFactory.normalizeBaseUrl("http://kondis.example.com"))
        assertEquals("https://kondis.example.com", KondisApiFactory.normalizeBaseUrl("https://kondis.example.com"))
        assertEquals("https://kondis.example.com", KondisApiFactory.normalizeBaseUrl("HTTPS://Kondis.Example.com"))
        assertEquals("http://kondis.example.com", KondisApiFactory.normalizeBaseUrl("Http://kondis.example.com"))
    }

    @Test
    fun `surrounding whitespace is ignored`() {
        assertEquals("https://kondis.example.com", KondisApiFactory.normalizeBaseUrl("  kondis.example.com\n"))
        assertEquals("http://192.168.1.10:2293", KondisApiFactory.normalizeBaseUrl("\thttp://192.168.1.10:2293 "))
    }

    @Test
    fun `a trailing slash is dropped`() {
        assertEquals("https://kondis.example.com", KondisApiFactory.normalizeBaseUrl("kondis.example.com/"))
        assertEquals("https://kondis.example.com", KondisApiFactory.normalizeBaseUrl("https://kondis.example.com/"))
        assertEquals("http://192.168.1.10:2293", KondisApiFactory.normalizeBaseUrl("http://192.168.1.10:2293//"))
    }

    @Test
    fun `the query and fragment of an address copied from the browser are dropped`() {
        assertEquals(
            "https://kondis.example.com",
            KondisApiFactory.normalizeBaseUrl("https://kondis.example.com/#/feed"),
        )
        assertEquals("https://kondis.example.com", KondisApiFactory.normalizeBaseUrl("kondis.example.com?next=feed"))
    }

    @Test
    fun `an address without a scheme still rejects API paths`() {
        assertThrows(IllegalArgumentException::class.java) {
            KondisApiFactory.normalizeBaseUrl("kondis.example.com/api/v1")
        }
    }

    @Test
    fun `schemes other than http and https are rejected`() {
        assertThrows(IllegalArgumentException::class.java) {
            KondisApiFactory.normalizeBaseUrl("ftp://kondis.example.com")
        }
        assertThrows(IllegalArgumentException::class.java) {
            KondisApiFactory.normalizeBaseUrl("://kondis.example.com")
        }
    }

    @Test
    fun `blank or malformed addresses are rejected`() {
        assertThrows(IllegalArgumentException::class.java) { KondisApiFactory.normalizeBaseUrl("") }
        assertThrows(IllegalArgumentException::class.java) { KondisApiFactory.normalizeBaseUrl("   ") }
        assertThrows(IllegalArgumentException::class.java) { KondisApiFactory.normalizeBaseUrl("kondis example.com") }
    }

    @Test
    fun `external OAuth access token is sent as a standard Authorization bearer`() {
        val headers = KondisApiFactory.authHeaders(accessToken = null, externalAccessToken = "cf-access-token")

        assertEquals(mapOf("Authorization" to "Bearer cf-access-token"), headers)
    }

    @Test
    fun `both credentials are attached together when signed in through a perimeter gateway`() {
        val headers =
            KondisApiFactory.authHeaders(
                accessToken = "kondis-token",
                externalAccessToken = "cf-access-token",
            )

        assertEquals(
            mapOf(
                "Authorization" to "Bearer cf-access-token",
                "X-Kondis-Authorization" to "Bearer kondis-token",
            ),
            headers,
        )
    }

    @Test
    fun `no headers are attached before any sign-in has happened`() {
        assertEquals(
            emptyMap<String, String>(),
            KondisApiFactory.authHeaders(accessToken = null, externalAccessToken = null),
        )
    }

    @Test
    fun `media credentials go only to the server's own origin`() {
        val server = "https://kondis.example".toHttpUrl()
        assertTrue(
            KondisApiFactory.sameOrigin(server, "https://kondis.example/api/v1/activity-images/1/video".toHttpUrl()),
        )
        assertTrue(KondisApiFactory.sameOrigin(server, "https://kondis.example:443/x".toHttpUrl()))
        assertFalse(KondisApiFactory.sameOrigin(server, "http://kondis.example/x".toHttpUrl()))
        assertFalse(KondisApiFactory.sameOrigin(server, "https://cdn.kondis.example/x".toHttpUrl()))
        assertFalse(KondisApiFactory.sameOrigin(server, "https://kondis.example:8443/x".toHttpUrl()))
    }
}
