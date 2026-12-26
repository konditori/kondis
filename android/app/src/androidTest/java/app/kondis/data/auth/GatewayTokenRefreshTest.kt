package app.kondis.data.auth

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.AppSettings
import app.kondis.di.AppModule
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Requests that find the gateway's token expired, with the device's own key store, storage and connections. */
@RunWith(AndroidJUnit4::class)
class GatewayTokenRefreshTest {
    private val context = OwnStorage(InstrumentationRegistry.getInstrumentation().targetContext)
    private val client = OkHttpClient()
    private val json = AppModule.provideJson()
    private val session = SecureSessionStore(context)
    private val auth =
        ExternalAuthManager(context, session, DynamicClientRegistrar(client, json)).apply {
            // AppAuth only talks HTTPS by itself.
            appAuthConfiguration =
                AppAuthConfiguration
                    .Builder()
                    .setConnectionBuilder { uri -> URL(uri.toString()).openConnection() as HttpURLConnection }
                    .build()
        }
    private val apiFactory = KondisApiFactory(client, json, auth)

    /** The refresh tokens the provider was sent, in order. */
    private val refreshes = CopyOnWriteArrayList<String>()

    /** Opens once every request is under way. Until then the provider holds its answer. */
    private val allAsked = CountDownLatch(REQUESTS)

    @Volatile
    private var providerIsDown = false

    /** The session's file as it was when each request with the new token came. */
    private val filesOnRequest = CopyOnWriteArrayList<String>()

    /** The gateway with the server behind it, and the identity provider, which takes each refresh token once. */
    private val server =
        MockWebServer().apply {
            dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse =
                        when {
                            request.url.encodedPath == "/token" -> {
                                refresh(request.body!!.utf8())
                            }

                            request.headers["Authorization"] == "Bearer new-access" -> {
                                filesOnRequest += context.sessionFile().readText()
                                MockResponse(body = USER)
                            }

                            else -> {
                                MockResponse(code = 401)
                            }
                        }
                }
        }

    @Before
    fun setUp() {
        server.start()
        runBlocking { session.setExternalAuthState(expiredState()) }
    }

    @After
    fun tearDown() {
        server.close()
        context.clear()
    }

    @Test
    fun requestsShareOneRefreshAndAllGetAnswers() {
        val users =
            runBlocking {
                withTimeout(TIMEOUT_MS) {
                    List(REQUESTS) {
                        async(Dispatchers.IO, CoroutineStart.UNDISPATCHED) {
                            allAsked.countDown()
                            apiFactory.create(settings()).me().id
                        }
                    }.awaitAll()
                }
            }

        assertEquals(List(REQUESTS) { "user-1" }, users)
        assertEquals(listOf("old-refresh"), refreshes)
        assertEquals("new-refresh", storedRefreshToken())
        assertFalse(auth.reauthorizationRequired.value)
        // The old refresh token is spent, so the app could die at any moment from here and still be signed in.
        val file = context.sessionFile().readText()
        assertEquals(List(REQUESTS) { file }, filesOnRequest)
    }

    @Test
    fun aLostConnectionToTheProviderEndsNothing() {
        repeat(REQUESTS) { allAsked.countDown() }
        providerIsDown = true
        val failure = runBlocking { withTimeout(TIMEOUT_MS) { runCatching { apiFactory.create(settings()).me() } } }

        assertTrue(failure.isFailure)
        assertFalse(auth.reauthorizationRequired.value)
        assertEquals("old-refresh", storedRefreshToken())

        providerIsDown = false
        assertEquals("user-1", runBlocking { withTimeout(TIMEOUT_MS) { apiFactory.create(settings()).me().id } })
        assertEquals("new-refresh", storedRefreshToken())
    }

    private fun refresh(form: String): MockResponse {
        if (providerIsDown) return MockResponse.Builder().onRequestStart(SocketEffect.CloseSocket()).build()
        val token = Regex("refresh_token=([^&]+)").findAll(form).last().groupValues[1]
        val spent = token in refreshes || token != "old-refresh"
        refreshes += token
        check(allAsked.await(TIMEOUT_MS, TimeUnit.MILLISECONDS)) { "Not every request started" }
        if (spent) return MockResponse(code = 400, body = """{"error":"invalid_grant"}""")
        return MockResponse(
            body =
                """{"access_token":"new-access","token_type":"Bearer","expires_in":3600,""" +
                    """"refresh_token":"new-refresh"}""",
        )
    }

    private fun settings() =
        AppSettings(serverUrl = server.url("/").toString().trimEnd('/'), accessToken = "kondis-token")

    private fun storedRefreshToken() =
        runBlocking { session.externalAuthState() }?.let { AuthState.jsonDeserialize(it).refreshToken }

    /** What a browser sign-in stored whose access token has expired since. */
    private fun expiredState(): String {
        val url = Uri.parse(server.url("/token").toString())
        val request =
            AuthorizationRequest
                .Builder(
                    AuthorizationServiceConfiguration(url, url),
                    "client",
                    "code",
                    Uri.parse("app://host/callback"),
                ).build()
        val response = AuthorizationResponse.Builder(request).setAuthorizationCode("code").build()
        val tokens =
            TokenResponse
                .Builder(response.createTokenExchangeRequest())
                .setAccessToken("old-access")
                .setTokenType("Bearer")
                .setRefreshToken("old-refresh")
                .setAccessTokenExpirationTime(1)
                .build()
        return AuthState(response, tokens, null).jsonSerializeString()
    }

    /** Keeps the test's session apart from the one of the app that runs in this process. */
    private class OwnStorage(
        base: Context,
    ) : ContextWrapper(base) {
        private val names = CopyOnWriteArrayList<String>()

        override fun getApplicationContext(): Context = this

        override fun getSharedPreferences(
            name: String,
            mode: Int,
        ): SharedPreferences {
            names.addIfAbsent(PREFIX + name)
            return super.getSharedPreferences(PREFIX + name, mode)
        }

        fun sessionFile() = File(dataDir, "shared_prefs/${PREFIX}kondis_secure_session.xml")

        fun clear() = names.forEach { baseContext.deleteSharedPreferences(it) }
    }

    private companion object {
        const val USER =
            """{"id":"user-1","email":"a@example.com","firstName":"A","lastName":"B","role":"user"}"""
        const val REQUESTS = 7
        const val TIMEOUT_MS = 30_000L
        const val PREFIX = "gateway_test_"
    }
}
