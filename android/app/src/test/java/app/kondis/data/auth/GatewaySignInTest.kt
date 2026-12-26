package app.kondis.data.auth

import android.app.Application
import android.os.Looper
import androidx.lifecycle.ViewModelStore
import androidx.test.core.app.ApplicationProvider
import app.kondis.data.FakeAndroidKeyStore
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.di.AppModule
import app.kondis.recording.RecordingManager
import app.kondis.recording.RecordingStore
import app.kondis.ui.AppViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import net.openid.appauth.AuthState
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog
import retrofit2.HttpException
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The app's requests to a server behind a gateway, which only lets access tokens through that its identity provider
 * gave out. The provider follows what common ones document about refresh tokens.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class GatewaySignInTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val json = AppModule.provideJson()
    private val client = OkHttpClient()
    private val session = SecureSessionStore(context.also { FakeAndroidKeyStore.install() })
    private val settings = SettingsRepository(context, session)
    private val auth =
        ExternalAuthManager(context, session, DynamicClientRegistrar(client, json))
            .apply { appAuthConfiguration = plainHttp }
    private val apiFactory = KondisApiFactory(client, json, auth)
    private val callers = CoroutineScope(Dispatchers.IO)
    private val provider = Provider()
    private val viewModels = ViewModelStore()

    private val server =
        MockWebServer().apply {
            dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        val bearer = request.headers["Authorization"]?.removePrefix("Bearer ")
                        return if (bearer in provider.accessTokens) MockResponse(body = USER) else MockResponse(401)
                    }
                }
        }

    @Before
    fun setUp() {
        server.start()
        provider.server.start()
        runBlocking {
            settings.setServerUrl(server.url("/").toString().trimEnd('/'))
            settings.setSession("kondis-token", "user-1", "user")
            session.setExternalAuthState(signedInState(provider.server, "r0"))
        }
    }

    @After
    fun tearDown() {
        viewModels.clear()
        // The settings are shared by all tests, and one's change still under way would block the next. This one waits
        // for those before it.
        val last = callers.launch { settings.setAccount("user-1", "user") }
        await("the settings") { last.isCompleted }
        callers.cancel()
        server.close()
        provider.server.close()
    }

    @Test
    fun `a provider that ends the sign-in when a refresh token comes twice never sees one twice`() {
        repeat(5) { assertEquals(List(7) { "ok" }, requests(7)) }
        assertTrue(provider.refreshes.size >= 5)
        assertEquals(provider.refreshes.distinct(), provider.refreshes)
        assertFalse(auth.reauthorizationRequired.value)
    }

    @Test
    fun `a refresh token that the provider does not replace is used again`() {
        provider.rotates = false

        repeat(3) { assertEquals(List(3) { "ok" }, requests(3)) }
        assertEquals(setOf("r0"), provider.refreshes.toSet())
        assertEquals("r0", storedRefreshToken())
    }

    @Test
    fun `new tokens lost on the way are asked for again, where the provider allows that`() {
        provider.reuseWindow = true
        provider.losesAnswers = true
        assertEquals(List(3) { "HTTP 401" }, requests(3))
        assertEquals("r0", storedRefreshToken())

        provider.losesAnswers = false
        assertEquals(List(3) { "ok" }, requests(3))
        assertFalse(auth.reauthorizationRequired.value)
    }

    @Test
    fun `new tokens lost on the way end in a new sign-in, where the provider takes a refresh token once`() {
        provider.losesAnswers = true
        requests(1)
        assertFalse(auth.reauthorizationRequired.value)

        provider.losesAnswers = false
        requests(1)
        assertTrue(auth.reauthorizationRequired.value)
    }

    @Test
    fun `a refresh that fails for now signs nobody out, and the next request tries again`() {
        val troubles =
            mapOf(
                "lost connection" to MockResponse.Builder().onRequestStart(SocketEffect.CloseSocket()).build(),
                "a proxy's error page" to MockResponse(code = 502, body = "<html>Bad gateway</html>"),
                "an empty answer" to MockResponse(code = 503),
                "the provider's own error" to MockResponse(code = 500, body = """{"error":"server_error"}"""),
                "a busy provider" to MockResponse(code = 503, body = """{"error":"temporarily_unavailable"}"""),
            )
        troubles.forEach { (name, answer) ->
            provider.trouble = { answer }
            val stored = storedRefreshToken()
            openApp()
            assertEquals(name, List(7) { "HTTP 401" }, requests(7))
            assertFalse(name, auth.reauthorizationRequired.value)
            assertEquals(name, "kondis-token", kondisToken())
            assertEquals(name, stored, storedRefreshToken())

            provider.trouble = null
            assertEquals(name, List(7) { "ok" }, requests(7))
            assertEquals(name, "kondis-token", kondisToken())
        }
    }

    @Test
    fun `an ended sign-in asks for a new one`() {
        provider.trouble = { MockResponse(code = 400, body = """{"error":"invalid_grant"}""") }

        assertEquals(listOf("HTTP 401"), requests(1))
        assertTrue(auth.reauthorizationRequired.value)
    }

    /** What the app does with the session when it starts. Returns once its first request has failed. */
    private fun openApp() {
        ShadowLog.clear()
        AppViewModel(
            context,
            settings,
            apiFactory,
            ServerCapabilityProber(context, client, json),
            auth,
            RecordingManager(RecordingStore(context, json)),
        ).also { viewModels.put("app", it) }
        await("the app's first request") {
            ShadowLog.getLogs().any { it.msg.startsWith("Could not load the signed-in account") }
        }
    }

    /** How [count] requests at once ended. */
    private fun requests(count: Int): List<String> {
        val answers =
            List(count) {
                callers.async {
                    try {
                        apiFactory.create(settings.settings.first()).me()
                        "ok"
                    } catch (error: HttpException) {
                        "HTTP ${error.code()}"
                    }
                }
            }
        await("the answers") { answers.all { it.isCompleted } }
        return runBlocking { answers.map { it.await() } }
    }

    private fun kondisToken() = runBlocking { settings.settings.first().accessToken }

    private fun storedRefreshToken() =
        runBlocking { session.externalAuthState() }?.let { AuthState.jsonDeserialize(it).refreshToken }

    /** Runs the main thread, on which AppAuth answers, until [condition] holds. */
    private fun await(
        what: String,
        condition: () -> Boolean,
    ) {
        val until = System.nanoTime() + 15_000_000_000
        while (!condition()) {
            check(System.nanoTime() < until) { "Waited too long for $what; refreshes: ${provider.refreshes}" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(2)
        }
    }

    /** Gives out tokens that have expired by the time they come, so that every round of requests refreshes. */
    private class Provider {
        val refreshes = CopyOnWriteArrayList<String>()

        /** The access tokens the gateway lets through. */
        val accessTokens = CopyOnWriteArrayList<String>()

        /** Whether each refresh token is replaced when it is used. */
        @Volatile
        var rotates = true

        /** Whether the refresh token before the current one still works, as after an answer that was lost. */
        @Volatile
        var reuseWindow = false

        /** What the provider answers instead of tokens. */
        @Volatile
        var trouble: (() -> MockResponse)? = null

        /** Whether the connection breaks while the new tokens are on their way. */
        @Volatile
        var losesAnswers = false

        private var current: String? = "r0"
        private var previous: String? = null

        val server =
            MockWebServer().apply {
                dispatcher =
                    object : Dispatcher() {
                        override fun dispatch(request: RecordedRequest) = answer(request.body!!.utf8())
                    }
            }

        @Synchronized
        private fun answer(form: String): MockResponse {
            val refreshToken = Regex("refresh_token=([^&]+)").findAll(form).last().groupValues[1]
            trouble?.let { return it() }
            refreshes += refreshToken
            val known = refreshToken == current || (reuseWindow && refreshToken == previous)
            if (!known) {
                // A token that was stolen, for all the provider knows: the whole sign-in ends.
                current = null
                previous = null
                accessTokens.clear()
                return MockResponse(code = 400, body = """{"error":"invalid_grant"}""")
            }
            val accessToken = "access-${refreshes.size}"
            accessTokens += accessToken
            if (rotates) {
                previous = refreshToken
                current = "r${refreshes.size}"
            }
            val replacement = if (rotates) ""","refresh_token":"$current"""" else ""
            return MockResponse
                .Builder()
                .body("""{"access_token":"$accessToken","token_type":"Bearer","expires_in":1$replacement}""")
                .apply { if (losesAnswers) onResponseBody(SocketEffect.CloseSocket()) }
                .build()
        }
    }
}

private const val USER =
    """{"id":"user-1","email":"a@example.com","firstName":"A","lastName":"B","role":"user"}"""
