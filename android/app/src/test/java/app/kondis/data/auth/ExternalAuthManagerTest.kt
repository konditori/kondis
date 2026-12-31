package app.kondis.data.auth

import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import app.kondis.data.FakeAndroidKeyStore
import app.kondis.data.settings.SettingsRepository
import app.kondis.di.AppModule
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import net.openid.appauth.AppAuthConfiguration
import net.openid.appauth.AuthState
import net.openid.appauth.AuthorizationRequest
import net.openid.appauth.AuthorizationResponse
import net.openid.appauth.AuthorizationServiceConfiguration
import net.openid.appauth.TokenResponse
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/** Refreshes of the gateway's token, against an identity provider that takes each refresh token only once. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ExternalAuthManagerTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val provider = MockWebServer()
    private val session = SecureSessionStore(context.also { FakeAndroidKeyStore.install() })
    private val auth =
        ExternalAuthManager(context, session, DynamicClientRegistrar(OkHttpClient(), AppModule.provideJson()))
            .apply { appAuthConfiguration = plainHttp }
    private val callers = CoroutineScope(Dispatchers.IO)

    /** The refresh tokens the provider was sent, in order. */
    private val refreshes = CopyOnWriteArrayList<String>()

    /** Holds the provider's answers while it is not open. */
    @Volatile
    private var gate = CountDownLatch(0)

    /** What the provider answers instead of new tokens. */
    @Volatile
    private var failure: MockResponse? = null

    @Volatile
    private var lifetimeSeconds = 900

    @Before
    fun setUp() {
        provider.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val token = Regex("refresh_token=([^&]+)").findAll(request.body!!.utf8()).last().groupValues[1]
                    val spent = !refreshes.addIfAbsent(token)
                    if (spent) refreshes += "$token again"
                    val answer = failure ?: if (spent) invalidGrant else tokens("${token}x")
                    gate.await(20, TimeUnit.SECONDS)
                    return answer
                }
            }
        provider.start()
        signIn("a")
    }

    @After
    fun tearDown() {
        gate.countDown()
        callers.cancel()
        provider.close()
    }

    @Test
    fun `requests that find the token expired share one refresh`() {
        val requests = List(7) { request() }

        assertEquals(List(7) { "access-ax" }, requests.map(::result))
        assertEquals(listOf("a"), refreshes)
        assertFalse(auth.reauthorizationRequired.value)
        assertEquals("ax", stored()?.refreshToken)
    }

    @Test
    fun `a token that is still good is used without a refresh`() {
        signIn("a", expired = false)

        assertEquals(List(3) { "access-a" }, List(3) { request() }.map(::result))
        assertEquals(emptyList<String>(), refreshes)
    }

    @Test
    fun `no refresh token is ever sent twice, whenever the requests come`() {
        lifetimeSeconds = 1 // Within AppAuth's tolerance, so every token has expired when it comes.
        val random = Random(7)
        val requests =
            List(150) {
                val wait = random.nextLong(600)
                callers.async {
                    delay(wait)
                    auth.freshAccessTokenOrNull()
                }
            }

        assertTrue(requests.map(::result).all { it?.startsWith("access-ax") == true })
        assertEquals(emptyList<String>(), refreshes.filter { it.endsWith("again") })
        assertTrue("Only ${refreshes.size} refreshes", refreshes.size > 5)
        assertFalse(auth.reauthorizationRequired.value)
    }

    @Test
    fun `a refresh runs to its end when every request for it gives up`() {
        val requests = hold { List(3) { request() } }
        requests.forEach { it.cancel() }
        gate.countDown()

        await("the new tokens") { stored()?.refreshToken == "ax" }
        assertEquals("access-ax", result(request()))
        assertEquals(listOf("a"), refreshes)
    }

    @Test
    fun `a request that gives up does not take the others with it`() {
        val first = hold { request() }
        val others = List(3) { request() }
        first.cancel()
        gate.countDown()

        assertEquals(List(3) { "access-ax" }, others.map(::result))
        assertEquals(listOf("a"), refreshes)
    }

    @Test
    fun `a sign-out during a refresh stands`() {
        val request = hold { request() }
        runBlocking { auth.signOut() }
        assertNull("A signed-out request waits for nothing", result(request()))
        gate.countDown()
        result(request)

        assertNull(stored())
        assertNull(result(request()))
        assertEquals(listOf("a"), refreshes)
    }

    @Test
    fun `another server chosen during a refresh leaves no session behind`() {
        val settings = SettingsRepository(context, session)
        runBlocking { settings.setServerUrl("https://one.example") }
        signIn("a")
        val request = hold { request() }
        runBlocking { settings.setServerUrl("https://two.example") }
        gate.countDown()
        result(request)

        assertNull(stored())
    }

    @Test
    fun `a new sign-in during a refresh stands, and its requests do not wait for the old one`() {
        val old = hold { request() }
        signIn("b", expired = false)
        assertEquals("access-b", result(request()))
        gate.countDown()
        result(old)

        assertEquals("b", stored()?.refreshToken)
        assertEquals("access-b", result(request()))
        assertEquals(listOf("a"), refreshes)
    }

    @Test
    fun `an ended grant does not ask for sign-in once someone has signed in again`() {
        failure = invalidGrant
        val old = hold { request() }
        signIn("b", expired = false)
        gate.countDown()
        result(old)

        assertFalse(auth.reauthorizationRequired.value)
        assertEquals("access-b", result(request()))
    }

    @Test
    fun `the refresh of a new sign-in survives the end of the old one`() {
        val old = hold { request() }
        signIn("b")
        val new = List(3) { request() }
        gate.countDown()

        result(old)
        assertEquals(List(3) { "access-bx" }, new.map(::result))
        assertEquals("access-bx", result(request()))
        assertEquals(listOf("a", "b"), refreshes)
    }

    @Test
    fun `a refresh that fails for now asks for no sign-in, and the next request tries again`() {
        failure = MockResponse(code = 503, body = "down")
        val requests = hold { List(3) { request() } }
        gate.countDown()

        assertEquals(listOf(null, null, null), requests.map(::result))
        assertFalse(auth.reauthorizationRequired.value)
        assertEquals("a", stored()?.refreshToken)

        failure = null
        refreshes.clear() // It never took the token.
        assertEquals("access-ax", result(request()))
        assertEquals("ax", stored()?.refreshToken)
    }

    @Test
    fun `an ended grant asks for sign-in, once for all requests, until there is a new one`() {
        failure = invalidGrant
        val requests = hold { List(3) { request() } }
        gate.countDown()

        assertEquals(listOf(null, null, null), requests.map(::result))
        assertTrue(auth.reauthorizationRequired.value)
        assertEquals(listOf("a"), refreshes)

        assertNull(result(request()))
        failure = null
        signIn("b")
        assertEquals("access-bx", result(request()))
    }

    @Test
    fun `a token that is still good is not stored again`() {
        signIn("a", expired = false)
        val before = storedBytes()
        repeat(3) { result(request()) }

        assertEquals(before, storedBytes())
    }

    @Test
    fun `a stored session that cannot be read stops no later one`() {
        runBlocking { session.setExternalAuthState("{") }
        assertNull(result(request()))

        signIn("b")
        assertEquals("access-bx", result(request()))
    }

    @Test
    fun `the log names no token`() {
        signIn("secret")
        result(request())
        failure = MockResponse(code = 503, body = "down")
        signIn("secret2")
        result(request())
        failure = invalidGrant
        result(request())

        val lines = ShadowLog.getLogs().map { "${it.msg} ${it.throwable?.stackTraceToString()}" }
        assertTrue(lines.any { "Could not refresh the access token" in it })
        assertEquals(emptyList<String>(), lines.filter { "secret" in it })
    }

    private fun request(): Deferred<String?> = callers.async { auth.freshAccessTokenOrNull() }

    /** What [request] got. The main thread runs meanwhile: AppAuth answers on it. */
    private fun result(request: Deferred<String?>): String? {
        await("an access token") { request.isCompleted }
        return runBlocking { request.await() }
    }

    /** Runs [start], and returns once the provider has a refresh that it holds until the gate opens. */
    private fun <T> hold(start: () -> T): T {
        gate = CountDownLatch(1)
        return start().also { await("a refresh") { refreshes.isNotEmpty() } }
    }

    private fun await(
        what: String,
        condition: () -> Boolean,
    ) {
        val until = System.nanoTime() + 15_000_000_000
        while (!condition()) {
            check(System.nanoTime() < until) { "Waited too long for $what; refreshes: $refreshes" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(2)
        }
    }

    private fun stored(): AuthState? = runBlocking { session.externalAuthState() }?.let(AuthState::jsonDeserialize)

    /** The encrypted session. Each write encrypts it differently. */
    private fun storedBytes(): List<String> =
        context
            .getSharedPreferences("kondis_secure_session", Context.MODE_PRIVATE)
            .all
            .filterKeys { !it.startsWith("__androidx_security") }
            .values
            .map { it as String }

    private fun signIn(
        refreshToken: String,
        expired: Boolean = true,
    ) = runBlocking { session.setExternalAuthState(signedInState(provider, refreshToken, expired)) }

    private fun tokens(name: String) =
        MockResponse
            .Builder()
            .addHeader("Content-Type", "application/json")
            .body(
                """{"access_token":"access-$name","token_type":"Bearer","expires_in":$lifetimeSeconds,"refresh_token":"$name"}""",
            ).build()

    private val invalidGrant = MockResponse(code = 400, body = """{"error":"invalid_grant"}""")
}

/** AppAuth only talks HTTPS, which the tests' identity provider has no certificate for. */
internal val plainHttp =
    AppAuthConfiguration
        .Builder()
        .setConnectionBuilder { uri -> URL(uri.toString()).openConnection() as HttpURLConnection }
        .build()

/** What a finished browser sign-in at [provider] stores. */
internal fun signedInState(
    provider: MockWebServer,
    refreshToken: String,
    expired: Boolean = true,
): String {
    val url = Uri.parse(provider.url("/token").toString())
    val request =
        AuthorizationRequest
            .Builder(AuthorizationServiceConfiguration(url, url), "client", "code", Uri.parse("app://host/callback"))
            .build()
    val response = AuthorizationResponse.Builder(request).setAuthorizationCode("code").build()
    val tokens =
        TokenResponse
            .Builder(response.createTokenExchangeRequest())
            .setAccessToken("access-$refreshToken")
            .setTokenType("Bearer")
            .setRefreshToken(refreshToken)
            .setAccessTokenExpirationTime(System.currentTimeMillis() + if (expired) -60_000 else 900_000)
            .build()
    return AuthState(response, tokens, null).jsonSerializeString()
}
