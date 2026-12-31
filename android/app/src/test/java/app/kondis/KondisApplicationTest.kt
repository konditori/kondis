package app.kondis

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.room.Room
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.impl.WorkManagerImpl
import app.kondis.data.FakeAndroidKeyStore
import app.kondis.data.announceNetwork
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.auth.plainHttp
import app.kondis.data.auth.signedInState
import app.kondis.data.local.KondisDatabase
import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.strength.PendingStrengthOp
import app.kondis.strength.SYNC_NOW
import app.kondis.strength.StrengthCache
import app.kondis.strength.StrengthCatalog
import app.kondis.strength.StrengthContext
import app.kondis.strength.StrengthDocument
import app.kondis.strength.StrengthWorkout
import app.kondis.strength.strengthJson
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Headers.Companion.headersOf
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.util.ReflectionHelpers
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Opens the whole app, which then stays open for the rest of the process, with everything that it does while it is
 * open. The graphics mode is one that no other test has with this SDK: Robolectric then loads the app's classes for
 * this test alone, so that no other test meets the open app or its settings. The app can be opened only once there.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = KondisApplication::class, sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class KondisApplicationTest {
    private val app = ApplicationProvider.getApplicationContext<KondisApplication>()
    private val work = WorkManager.getInstance(app)

    /** What the server was asked for, in order. */
    private val requests = CopyOnWriteArrayList<String>()

    /** The requests of each kind of sync after the app is opened. No one is answered before both are there. */
    private val bothAsked = CountDownLatch(2)

    @Volatile
    private var opened = false

    /** The server, which is down, and the gateway in front of it. */
    private val server =
        MockWebServer().apply {
            dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest) = answer(request)
                }
        }

    @After
    fun tearDown() {
        work.cancelAllWork().result.get()
        // WorkManager is one per process, which here runs more than one app.
        WorkManagerImpl.setDelegate(null)
        server.close()
    }

    @Test
    fun `opening the app tries a queued workout and a strength edit again, both at once`() {
        // Android creates this provider of the manifest before the app, Robolectric only when asked. It tells the
        // app when it is opened.
        checkNotNull(app.contentResolver.acquireContentProviderClient("${app.packageName}.androidx-startup")).close()
        server.start()
        FakeAndroidKeyStore.install()
        val session = SecureSessionStore(app)
        val account = store(session)
        app.activityRepository.get().requestQueuedWorkoutSync()
        runBlocking { app.strengthRepository.get().sendWaitingEdits(account) }
        await("the first tries") { SYNCS.all(::waitsToTryAgain) }
        assertEquals(listOf(EDITS, UPLOAD), requests.sorted())
        requests.clear()
        val waiting = SYNCS.map(::syncs)
        // By now the gateway's token has expired too.
        runBlocking { session.setExternalAuthState(signedInState(server, "refresh-0")) }
        opened = true

        ActivityScenario.launch(ComponentActivity::class.java).use {
            await("the other tries") { TRIES.all { name -> syncs(name).any { it.state == WorkInfo.State.SUCCEEDED } } }
        }

        assertEquals("the tries that ran at the same time", 0L, bothAsked.count)
        assertEquals(listOf(EDITS, UPLOAD, TOKEN), requests.sorted())
        assertEquals(listOf(1, 1), TRIES.map { syncs(it).size })
        // The syncs themselves still wait, in case the app is closed before those tries get anywhere.
        assertEquals(waiting, SYNCS.map(::syncs))
    }

    /** Signs in, and stores a workout and a strength edit that the server does not have. Returns the account. */
    private fun store(session: SecureSessionStore): String {
        val serverUrl = server.url("/").toString().trimEnd('/')
        val account = "$serverUrl|user-1"
        val gpx = File(app.filesDir, "kondis-1.gpx").apply { writeText("<gpx/>") }
        val strength = StrengthDocument(StrengthWorkout("own", "Legs", "active", START), StrengthContext())
        runBlocking {
            SettingsRepository(app, session).apply {
                setServerUrl(serverUrl)
                setSession("token", "user-1", "user")
            }
            // The app's own database, before the app opens it.
            val database = Room.databaseBuilder(app, KondisDatabase::class.java, "kondis.db").build()
            database.activityDao().upsertQueuedWorkout(QueuedWorkoutEntity(account, "local-1", gpx.path, "Run", START))
            val document = strengthJson.encodeToString(StrengthDocument.serializer(), strength)
            val catalog = strengthJson.encodeToString(StrengthCatalog.serializer(), StrengthCatalog())
            database.strengthDao().save(StrengthCache(account, document, catalog))
            database.strengthDao().enqueue(listOf(PendingStrengthOp(account, "own", "op-1", 1, """{"type":"noop"}""")))
            database.close()
        }
        val api = ReflectionHelpers.getField<KondisApiFactory>(app.strengthRepository.get(), "apiFactory")
        ReflectionHelpers.getField<ExternalAuthManager>(api, "externalAuthManager").appAuthConfiguration = plainHttp
        return account
    }

    private fun answer(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath
        requests += path
        if (path == TOKEN) {
            // The other sync needs the token as well while this refresh is under way.
            waitFor { TRIES.all { name -> syncs(name).any { it.state == WorkInfo.State.RUNNING } } }
            return MockResponse(200, headersOf("Content-Type", "application/json"), NEW_TOKENS)
        }
        if (opened) {
            bothAsked.countDown()
            bothAsked.await(10, TimeUnit.SECONDS)
            if (request.headers["Authorization"] != "Bearer access-1") return MockResponse(code = 401)
        }
        return MockResponse(code = 503)
    }

    private fun syncs(name: String): List<WorkInfo> = work.getWorkInfosForUniqueWork(name).get()

    private fun waitsToTryAgain(name: String) =
        syncs(name).singleOrNull()?.let { it.state == WorkInfo.State.ENQUEUED && it.runAttemptCount == 1 } == true

    private fun await(
        what: String,
        done: () -> Boolean,
    ) = check(
        waitFor {
            shadowOf(Looper.getMainLooper()).idle()
            announceNetwork(app)
            done()
        },
    ) { "Waited too long for $what; requests: $requests; syncs: ${(SYNCS + TRIES).map(::syncs)}" }

    private fun waitFor(done: () -> Boolean): Boolean {
        repeat(1_500) {
            if (done()) return true
            Thread.sleep(10)
        }
        return false
    }

    private companion object {
        const val UPLOAD = "/api/v1/upload/activity"
        const val EDITS = "/api/v1/strength/workouts/own/ops"
        const val TOKEN = "/token"
        const val START = "2026-12-20T10:00:00Z"
        const val NEW_TOKENS =
            """{"access_token":"access-1","token_type":"Bearer","expires_in":900,"refresh_token":"refresh-1"}"""

        /** The syncs that wait for their next try, and the ones that try at once. */
        val SYNCS = listOf("queued-workout-sync", "strength-ops")
        val TRIES = listOf("queued-workout-retry", SYNC_NOW)
    }
}
