package app.kondis.data.remote

import android.app.Application
import android.os.Looper
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.test.core.app.ApplicationProvider
import app.kondis.data.FakeAndroidKeyStore
import app.kondis.data.auth.DynamicClientRegistrar
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.settings.SettingsRepository
import app.kondis.di.AppModule
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.robolectric.Shadows.shadowOf
import java.io.File
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

/** A server with an events socket, and the parts of a phone that talk to it, signed in. */
class RealtimeTestServer : AutoCloseable {
    val requests = CopyOnWriteArrayList<String>()

    /** The sockets open now. */
    val sockets = CopyOnWriteArrayList<WebSocket>()

    /** The session signed in now. The phone of an earlier test may still be closing down; it is refused. */
    @Volatile
    var token = ""
        private set

    /** Refuses the socket, as a server that is down would. */
    @Volatile
    var down = false

    /** Answers a photo sent to the activity at [path], or null to leave that to [api]. */
    var photos: (path: String, photo: String) -> MockResponse? = { _, _ -> null }

    /** Answers everything but the socket. */
    var api: (method: String, path: String) -> String? = { _, _ -> null }

    /** As [api], for a test that also looks at the query. */
    var apiWithQuery: (method: String, url: HttpUrl) -> String? = { method, url -> api(method, url.encodedPath) }

    private val server =
        MockWebServer().apply {
            dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest) = answer(request)
                }
            start()
        }

    val context: Application = ApplicationProvider.getApplicationContext()
    val json = AppModule.provideJson()
    private val client = OkHttpClient()
    private val session = SecureSessionStore(context.also { FakeAndroidKeyStore.install() })
    private val auth = ExternalAuthManager(context, session, DynamicClientRegistrar(client, json))

    /**
     * Kept in a store of its own. The app's lives as long as the process, and a test that ended while its main thread
     * was joining it leaves it locked: whoever comes later reads the settings, but never hears of a change.
     */
    val settings =
        SettingsRepository(
            context,
            PreferenceDataStoreFactory.create { File(context.filesDir, "${UUID.randomUUID()}.preferences_pb") },
            session,
        )
    val apiFactory = KondisApiFactory(client, json, auth)
    private val app =
        object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
    val events = ActivityEventClient(apiFactory, settings, auth, client, json, app.lifecycle)
    val accountKey get() = "${server.url("/").toString().trimEnd('/')}|user-1"

    init {
        runBlocking { settings.setServerUrl(server.url("/").toString()) }
        signIn()
        show(true)
    }

    fun signIn() {
        token = UUID.randomUUID().toString()
        runBlocking { settings.setSession(token, "user-1", "user") }
    }

    /** Puts the app on the screen, or in the background. */
    fun show(visible: Boolean) {
        app.lifecycle.currentState = if (visible) Lifecycle.State.STARTED else Lifecycle.State.CREATED
    }

    fun send(event: String) = sockets.forEach { it.send(event) }

    fun count(request: String) = requests.count { it == request }

    /** Runs the main thread until [condition] holds. */
    fun await(
        what: String,
        condition: () -> Boolean,
    ) {
        val until = System.nanoTime() + 20_000_000_000
        while (!condition()) {
            check(System.nanoTime() < until) { "Waited too long for $what; requests: $requests" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    /** Lets everything that is under way happen, until no request has come for [millis]. */
    fun settle(millis: Long = 700) {
        var seen = -1
        while (seen != requests.size) {
            seen = requests.size
            val until = System.nanoTime() + millis * 1_000_000
            await("quiet") { System.nanoTime() > until }
        }
    }

    override fun close() {
        show(false)
        sockets.forEach { it.close(1001, null) }
        server.close()
    }

    private fun answer(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath
        if (request.headers["X-Kondis-Authorization"] !=
            "Bearer $token"
        ) {
            return MockResponse.Builder().code(401).build()
        }
        if (path == "/events") {
            if (down) return MockResponse.Builder().code(503).build()
            return MockResponse.Builder().webSocketUpgrade(socket).build()
        }
        requests += "${request.method} $path"
        if (request.method == "POST" && path.endsWith("/images")) {
            photos(path, request.body?.utf8().orEmpty())?.let { return it }
        }
        if (path == "/api/v1/auth/activity-events-ticket") return ok("""{"token":"ticket","expiresAt":""}""")
        return apiWithQuery(request.method, request.url)?.let(::ok) ?: MockResponse.Builder().code(404).build()
    }

    private fun ok(body: String) = MockResponse.Builder().body(body).build()

    private val socket =
        object : WebSocketListener() {
            override fun onOpen(
                webSocket: WebSocket,
                response: Response,
            ) {
                sockets += webSocket
                webSocket.send("""{"type":"connected"}""")
            }

            override fun onClosing(
                webSocket: WebSocket,
                code: Int,
                reason: String,
            ) {
                sockets -= webSocket
            }

            override fun onFailure(
                webSocket: WebSocket,
                t: Throwable,
                response: Response?,
            ) {
                sockets -= webSocket
            }
        }
}
