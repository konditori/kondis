package app.kondis.ui

import android.app.Application
import android.net.Uri
import android.os.Looper
import androidx.browser.auth.AuthTabIntent
import androidx.lifecycle.ViewModelStore
import androidx.test.core.app.ApplicationProvider
import app.kondis.data.FakeAndroidKeyStore
import app.kondis.data.auth.AuthTabLaunch
import app.kondis.data.auth.DynamicClientRegistrar
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.auth.ServerCapabilityProber
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.di.AppModule
import app.kondis.recording.RecordingManager
import app.kondis.recording.RecordingStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import net.openid.appauth.AppAuthConfiguration
import okhttp3.Headers.Companion.headersOf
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
import java.net.HttpURLConnection
import java.net.URL
import java.util.Collections

/** Signing in to a server behind an OAuth gateway, and what ends the session. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class AppViewModelTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val requests = Collections.synchronizedList(mutableListOf<String>())
    private val server = MockWebServer()
    private val viewModels = ViewModelStore()
    private lateinit var settings: SettingsRepository
    private lateinit var auth: ExternalAuthManager
    private lateinit var newViewModel: () -> AppViewModel

    /** The answer to the question who is signed in. */
    @Volatile
    private var me = MockResponse(body = """{"id":"user-1","email":"a@b.c","name":"A","role":"user"}""")

    @Volatile
    private var refreshToken = "refresh-0"

    /** Whether the gateway hands out refresh tokens at all. */
    @Volatile
    private var refreshable = true

    @Before
    fun setUp() {
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) = answer(request)
            }
        server.start()
        FakeAndroidKeyStore.install()
        val json = AppModule.provideJson()
        val client = OkHttpClient()
        val session = SecureSessionStore(context)
        settings = SettingsRepository(context, session)
        auth = ExternalAuthManager(context, session, DynamicClientRegistrar(client, json))
        // AppAuth only talks HTTPS by itself.
        auth.appAuthConfiguration =
            AppAuthConfiguration
                .Builder()
                .setConnectionBuilder { URL(it.toString()).openConnection() as HttpURLConnection }
                .build()
        val apiFactory = KondisApiFactory(client, json, auth)
        newViewModel = {
            AppViewModel(
                context,
                settings,
                apiFactory,
                ServerCapabilityProber(context, client, json),
                auth,
                RecordingManager(RecordingStore(context, json)),
            ).also { viewModels.put("app", it) }
        }
        runBlocking { settings.setServerUrl(server.url("/").toString()) }
    }

    @After
    fun tearDown() {
        viewModels.clear()
        // The settings are shared by all tests, and a change to them still under way would block the next one.
        settle()
        server.close()
    }

    @Test
    fun `a browser sign-in asked for in the background opens when the app is opened again`() {
        val viewModel = newViewModel()
        val _ = viewModel.checkServer(server.url("/").toString())
        waitUntil { "/register" in requests && viewModel.loginStage.value is LoginStage.OAuthReady }
        settle()

        assertTrue(
            viewModel
                .nextLaunch()
                .authorizationUri
                .toString()
                .contains("/authorize"),
        )
    }

    @Test
    fun `after a new sign-in at the gateway a later sign-out starts with the server address`() {
        runBlocking { settings.setSession("token", "user-1", "user") }
        val viewModel = newViewModel()

        signInAtGateway(viewModel)

        assertEquals(LoginStage.EnteringServer, viewModel.loginStage.value)
    }

    @Test
    fun `without a Kondis session the gateway's sign-in is followed by the Kondis one`() {
        val viewModel = newViewModel()

        signInAtGateway(viewModel)

        assertEquals(LoginStage.OAuthSignedIn, viewModel.loginStage.value)
    }

    @Test
    fun `a redirect that comes after the browser reported a cancel still signs in`() {
        val viewModel = newViewModel()

        signInAtGateway(viewModel, cancelFirst = true)

        assertEquals(LoginStage.OAuthSignedIn, viewModel.loginStage.value)
        assertEquals(null, viewModel.loginError.value)
    }

    @Test
    fun `a sign-in the gateway refuses shows its reason`() {
        val viewModel = newViewModel()

        val _ = viewModel.checkServer(server.url("/").toString())
        val state = viewModel.nextLaunch().authorizationUri.getQueryParameter("state")
        val refusal = "error=access_denied&error_description=Not%20on%20the%20list&state=$state"
        val redirect = Uri.parse("org.kondis.app://kondis.org/oauth-callback?$refusal")
        val _ = viewModel.handleAuthTabResult(AuthTabIntent.RESULT_OK, redirect)
        waitUntil { viewModel.loginError.value != null }

        assertEquals("Not on the list", viewModel.loginError.value)
    }

    @Test
    @Config(qualifiers = "sv")
    fun `what goes wrong at sign-in is said in the language of the app`() {
        val viewModel = newViewModel()

        val _ = viewModel.checkServer("https://kondis.example/api/v1")
        waitUntil { viewModel.loginError.value != null }
        assertEquals(
            "Det är ingen serveradress. Ange den utan sökväg, till exempel https://kondis.example.com",
            viewModel.loginError.value,
        )

        val _ = viewModel.checkServer(server.url("/").toString())
        val _ = viewModel.nextLaunch()
        val _ = viewModel.handleAuthTabResult(AuthTabIntent.RESULT_CANCELED, null)
        waitUntil { viewModel.loginError.value != null }
        assertEquals("Inloggningen avbröts.", viewModel.loginError.value)
    }

    @Test
    fun `an expired sign-in without a refresh token asks for a new one at the gateway`() {
        refreshable = false
        signInAtGateway(newViewModel())

        assertEquals(null, onMain { auth.freshAccessTokenOrNull() })

        assertTrue(auth.reauthorizationRequired.value)
    }

    @Test
    fun `requests at the same time share one refresh of the gateway's token`() {
        signInAtGateway(newViewModel())

        val tokens =
            onMain {
                List(5) { async(Dispatchers.IO) { auth.freshAccessTokenOrNull() } }.awaitAll()
            }

        assertEquals(List(5) { "access-2" }, tokens)
        assertEquals(1, requests.count { it == "/token refresh-1" })
        assertFalse(auth.reauthorizationRequired.value)
    }

    @Test
    fun `a refused refresh asks for a new sign-in at the gateway`() {
        signInAtGateway(newViewModel())
        refreshToken = "revoked"

        assertEquals(null, onMain { auth.freshAccessTokenOrNull() })

        assertTrue(auth.reauthorizationRequired.value)
    }

    @Test
    fun `only Kondis itself ends the session`() {
        val page = "<html>Not here</html>"
        val refusals =
            listOf(
                MockResponse(code = 404, body = "404 page not found"),
                MockResponse(code = 403, body = page),
                MockResponse(code = 401, body = page),
                MockResponse(code = 401, body = """{"message":"Unauthorized"}"""),
            )
        for (refusal in refusals) assertEquals("token", tokenAfterStart(refusal))

        val expired = """{"message":"Invalid or expired access token","error":"Unauthorized","statusCode":401}"""
        assertEquals(null, tokenAfterStart(MockResponse(code = 401, body = expired)))
    }

    private fun tokenAfterStart(answer: MockResponse): String? {
        me = answer
        requests.clear()
        runBlocking { settings.setSession("token", "user-1", "user") }
        val _ = newViewModel()
        waitUntil { "/api/v1/auth/me" in requests }
        settle()
        return runBlocking { settings.settings.first().accessToken }
    }

    private fun signInAtGateway(
        viewModel: AppViewModel,
        cancelFirst: Boolean = false,
    ) {
        val _ = viewModel.checkServer(server.url("/").toString())
        val launch = viewModel.nextLaunch()
        if (cancelFirst) {
            val _ = viewModel.handleAuthTabResult(AuthTabIntent.RESULT_CANCELED, null)
            waitUntil { viewModel.loginError.value != null }
        }
        val state = launch.authorizationUri.getQueryParameter("state")
        val redirect = Uri.parse("org.kondis.app://kondis.org/oauth-callback?code=code-1&state=$state")
        val _ = viewModel.handleAuthTabResult(AuthTabIntent.RESULT_OK, redirect)
        waitUntil { viewModel.loginStage.value !is LoginStage.OAuthReady }
    }

    private fun AppViewModel.nextLaunch(): AuthTabLaunch = onMain { browserLaunch.first() }

    /** Runs [block] while the main looper, which this test's thread is, goes on. */
    private fun <T : Any?> onMain(block: suspend kotlinx.coroutines.CoroutineScope.() -> T): T {
        var result: Result<T>? = null
        val job = kotlinx.coroutines.CoroutineScope(Dispatchers.Main).launch { result = runCatching { block() } }
        waitUntil { job.isCompleted }
        return result!!.getOrThrow()
    }

    /** Time for what comes after the last request, which shows nowhere. */
    private fun settle() =
        repeat(30) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }

    private fun waitUntil(condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5_000
        while (!condition()) {
            check(System.currentTimeMillis() < deadline) { "Nothing happened; requests: $requests" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    private fun answer(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath
        val root = server.url("/").toString()
        if (path == "/token") return token(request)
        requests += path
        return when (path) {
            "/api/v1/auth/me" -> me
            "/api/v1/auth/capabilities" -> MockResponse(401, headersOf("WWW-Authenticate", "Bearer realm=\"Gateway\""))
            "/.well-known/oauth-authorization-server" -> MockResponse(body = metadata(root))
            "/register" -> MockResponse(code = 201, body = """{"client_id":"client"}""")
            else -> MockResponse(code = 404)
        }
    }

    private fun metadata(root: String) =
        """{"issuer":"$root","authorization_endpoint":"${root}authorize","token_endpoint":"${root}token",""" +
            """"registration_endpoint":"${root}register"}"""

    /** Takes each refresh token once. A new sign-in's access token has run out already, a refreshed one is good. */
    @Synchronized
    private fun token(request: RecordedRequest): MockResponse {
        val body = Uri.parse("?${request.body!!.utf8()}")
        val sent = body.getQueryParameter("refresh_token")
        requests += "/token ${sent ?: body.getQueryParameter("code")}"
        if (sent != null &&
            sent != refreshToken
        ) {
            return MockResponse(code = 400, body = """{"error":"invalid_grant"}""")
        }
        val next = (sent?.substringAfter('-')?.toInt() ?: 0) + 1
        refreshToken = "refresh-$next"
        val lifetime = if (sent == null) 1 else 900
        return MockResponse(
            headers = headersOf("Content-Type", "application/json"),
            body =
                """{"access_token":"access-$next","token_type":"Bearer","expires_in":$lifetime""" +
                    if (refreshable) ""","refresh_token":"refresh-$next"}""" else "}",
        )
    }
}
