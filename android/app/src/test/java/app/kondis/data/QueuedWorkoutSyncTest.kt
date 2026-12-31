package app.kondis.data

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Looper
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.impl.WorkManagerImpl
import app.kondis.data.auth.DynamicClientRegistrar
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.local.ActivityDetailEntity
import app.kondis.data.local.ActivityEntity
import app.kondis.data.local.KondisDatabase
import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.di.AppModule
import app.kondis.sync.WorkoutSyncWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.io.File
import java.net.SocketTimeoutException
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class QueuedWorkoutSyncTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val requests = Collections.synchronizedList(mutableListOf<String>())
    private val server = MockWebServer()
    private val database = Room.inMemoryDatabaseBuilder(context, KondisDatabase::class.java).build()
    private val dao = database.activityDao()
    private lateinit var repository: ActivityRepository
    private lateinit var accountKey: String
    private lateinit var gpx: File

    /** What the server says about the upload, and the name its activity has. */
    @Volatile
    private var upload = ""

    @Volatile
    private var remoteName: String? = null

    /** The answer to an upload of the first workout. */
    @Volatile
    private var refusal: MockResponse? = null

    /** The request the server takes half a minute to answer. No test waits for it: see [giveUpOnSlowAnswer]. */
    @Volatile
    private var slow = ""

    /** The server cannot be reached. */
    @Volatile
    private var down = false

    private var online = true

    /** Holds back the answer to an upload until it is open. */
    @Volatile
    private var answerUpload = CountDownLatch(0)
    private val app = CoroutineScope(Dispatchers.Default)
    private val uploads get() = synchronized(requests) { requests.count { it == "POST upload/activity" } }

    @Before
    fun setUp() =
        runTest {
            server.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        requests += "${request.method} ${request.url.encodedPath.removePrefix("/api/v1/")}"
                        val path = requests.last()
                        if (path == "POST upload/activity") answerUpload.await(10, TimeUnit.SECONDS)
                        if (down) return MockResponse(code = 503)
                        return when (path) {
                            "POST upload/activity" -> uploadAnswer(request)
                            "GET uploads" -> MockResponse(body = """{"uploads":[$upload]}""")
                            "GET activities/remote-1" -> MockResponse(body = activity("remote-1", remoteName))
                            "PUT activities/remote-1" -> MockResponse(body = activity("remote-1", "Lunch run"))
                            "POST activities/remote-1/images" -> MockResponse(code = 201, body = """{"id":"photo"}""")
                            else -> MockResponse(code = 404)
                        }
                    }
                }
            server.start()
            FakeAndroidKeyStore.install()
            val json = AppModule.provideJson()
            val client = OkHttpClient.Builder().addInterceptor(::giveUpOnSlowAnswer).build()
            val session = SecureSessionStore(context)
            val settings = SettingsRepository(context, session)
            val auth = ExternalAuthManager(context, session, DynamicClientRegistrar(client, json))
            val apiFactory = KondisApiFactory(client, json, auth)
            val images = ImageLoader(context, apiFactory, settings)
            repository = ActivityRepository(context, dao, apiFactory, settings, json, images)
            val serverUrl = server.url("/").toString().trimEnd('/')
            settings.setServerUrl(serverUrl)
            settings.setSession("token", "user-1", "user")
            accountKey = "$serverUrl|user-1"

            gpx = folder.newFile("kondis-1.gpx").apply { writeText("<gpx/>") }
            dao.saveQueuedWorkout(
                ActivityEntity(accountKey, "local-1", STARTED_AT, "lunch run", activity("local-1", "Lunch run"), true),
                ActivityDetailEntity(accountKey, "local-1", activity("local-1", "Lunch run"), 0),
                QueuedWorkoutEntity(accountKey, "local-1", gpx.path, "Lunch run", STARTED_AT),
            )
        }

    @After
    fun tearDown() {
        app.cancel()
        if (WorkManager.isInitialized()) {
            WorkManager
                .getInstance(context)
                .cancelAllWork()
                .result
                .get()
        }
        server.close()
        database.close()
    }

    @Test
    fun `an uploaded workout becomes the server's activity and gets its title`() =
        runTest {
            upload = """{"status":"parsed","activityId":"remote-1"}"""

            assertFalse(repository.syncQueuedWorkouts())

            assertEquals(
                listOf("POST upload/activity", "GET uploads", "GET activities/remote-1", "PUT activities/remote-1"),
                requests,
            )
            assertEquals(emptyList<QueuedWorkout>(), repository.queuedWorkouts().first())
            assertNull(dao.activity(accountKey, "local-1"))
            assertTrue(dao.activity(accountKey, "remote-1")!!.payload.contains("Lunch run"))
            assertFalse(gpx.exists())
        }

    @Test
    fun `a title given on the server meanwhile is kept`() =
        runTest {
            upload = """{"status":"duplicate","activityId":"remote-1"}"""
            remoteName = "Renamed on the web"

            assertFalse(repository.syncQueuedWorkouts())

            assertFalse(requests.any { it.startsWith("PUT") })
            assertTrue(dao.activity(accountKey, "remote-1")!!.payload.contains("Renamed on the web"))
        }

    @Test
    fun `a workout the server cannot import is reported, kept, and not retried without end`() =
        runTest {
            upload = """{"status":"failed","error":"no points found"}"""

            // The server may still try again by itself in the first minute.
            var now = 1_000_000L
            repository.now = { now }
            assertTrue(repository.syncQueuedWorkouts())
            assertEquals("no points found", failure())
            now += 31_000
            assertTrue(repository.syncQueuedWorkouts())
            now += 30_000
            assertFalse(repository.syncQueuedWorkouts())
            assertEquals("no points found", failure())
            assertEquals(1, requests.count { it == "POST upload/activity" })
            assertTrue(gpx.exists())
            assertNotNull(dao.activity(accountKey, "local-1"))

            // Asked again later, in case the server got it after all.
            upload = """{"status":"parsed","activityId":"remote-1"}"""
            assertFalse(repository.syncQueuedWorkouts())
            assertEquals(emptyList<QueuedWorkout>(), repository.queuedWorkouts().first())
        }

    @Test
    fun `a workout whose activity was deleted on the server is reported, kept, and not retried`() =
        runTest {
            upload = """{"status":"parsed","activityId":null}"""

            assertFalse(repository.syncQueuedWorkouts())

            val workout = repository.queuedWorkouts().first().single()
            assertTrue(workout.deletedOnServer)
            assertNull(workout.failure)
            assertTrue(gpx.exists())
        }

    @Test
    fun `a file that is refused is kept with the reason, and the next workout is sent`() =
        runTest {
            queueSecondWorkout()
            upload = """{"status":"parsed","activityId":"remote-1"}"""
            refusal = MockResponse(code = 413, body = "<html>413 Request Entity Too Large</html>")

            // Nothing for WorkManager to retry: the same file gets the same answer.
            assertFalse(repository.syncQueuedWorkouts())

            assertEquals("local-1", dao.queuedWorkouts(accountKey).single().localActivityId)
            assertEquals("HTTP 413", failure())
            assertTrue(gpx.exists())
            assertNotNull(dao.activity(accountKey, "local-1"))

            // Tried again when the user asks for it.
            refusal = null
            assertFalse(repository.syncQueuedWorkouts())
            assertEquals(emptyList<QueuedWorkout>(), repository.queuedWorkouts().first())
        }

    @Test
    fun `a workout whose file is gone is reported, and does not hold up the next one or retry without end`() =
        runTest {
            queueSecondWorkout()
            upload = """{"status":"parsed","activityId":"remote-1"}"""
            assertTrue(gpx.delete())

            assertFalse(repository.syncQueuedWorkouts())

            assertEquals("local-1", dao.queuedWorkouts(accountKey).single().localActivityId)
            assertEquals("The recorded file is missing", failure())
        }

    @Test
    fun `a file a firewall refuses does not stop the next one, and is tried again`() =
        runTest {
            queueSecondWorkout()
            upload = """{"status":"parsed","activityId":"remote-1"}"""
            refusal = MockResponse(code = 403, body = "<html>Blocked</html>")

            assertTrue(repository.syncQueuedWorkouts())

            assertEquals("local-1", dao.queuedWorkouts(accountKey).single().localActivityId)
            assertEquals("HTTP 403: refused by a firewall", failure())
            assertTrue(gpx.exists())
        }

    @Test
    fun `a server that is down or a session that ended stops the sync and blames no workout`() =
        runTest {
            queueSecondWorkout()
            for (code in listOf(401, 404, 429, 503)) {
                requests.clear()
                refusal = MockResponse(code = code)

                assertTrue(repository.syncQueuedWorkouts())

                assertEquals(listOf("POST upload/activity"), requests)
                assertEquals(listOf(null, null), repository.queuedWorkouts().first().map { it.failure })
            }
        }

    @Test
    fun `a workout the server has not read yet is tried again later`() =
        runTest {
            upload = """{"status":"processing"}"""

            assertTrue(repository.syncQueuedWorkouts())
            assertNull(failure())
        }

    @Test
    fun `a workout the server answers late counts as sent`() =
        runTest {
            slow = "POST upload/activity"
            upload = """{"status":"parsed","activityId":"remote-1"}"""

            assertFalse(repository.syncQueuedWorkouts())

            assertEquals(1, requests.count { it == "POST upload/activity" })
            assertEquals(emptyList<QueuedWorkout>(), repository.queuedWorkouts().first())
        }

    @Test
    fun `photos the server answers late are all sent, once`() =
        runTest {
            slow = "POST activities/remote-1/images"
            val photos =
                listOf("a.jpg", "b.jpg").mapIndexed { index, name ->
                    PickedPhoto(index + 1, Uri.fromFile(folder.newFile(name).apply { writeText(name) }))
                }

            assertEquals(2, repository.uploadImages("remote-1", photos).uploaded.size)

            assertEquals(2, requests.count { it == slow })
        }

    @Test
    fun `asking about a sent workout keeps the short limit`() =
        runTest {
            slow = "GET uploads"

            assertTrue(repository.syncQueuedWorkouts())

            assertEquals(1, requests.count { it == slow })
        }

    @Test
    fun `opening the app sends a workout that waits for its next try`() {
        val waiting = failOnce()
        openApp()

        await("the upload") { queued() == 0 }
        assertEquals(2, uploads)
        await("the try to end") { retry()?.state == WorkInfo.State.SUCCEEDED }
        // The sync has nothing left to do when its turn comes.
        assertEquals(waiting, sync())
        assertFalse(runBlocking { repository.syncQueuedWorkouts() })
        assertEquals(2, uploads)
    }

    @Test
    fun `opening the app many times during an upload starts no other`() {
        val waiting = failOnce()
        answerUpload = CountDownLatch(1)
        openApp()
        await("the upload to start") { uploads == 2 }
        val running = retry()!!

        runBlocking { List(20) { app.async { repository.retryQueuedWorkouts() } }.awaitAll() }
        settle()
        assertEquals(running.id, retry()?.id)
        assertEquals(waiting, sync())
        answerUpload.countDown()

        await("the upload") { queued() == 0 }
        await("the try to end") { retry()?.state == WorkInfo.State.SUCCEEDED }
        settle()
        assertEquals(running.id, retry()?.id)
        assertEquals(2, uploads)
    }

    @Test
    fun `opening the app many times with an unreachable server tries once at a time`() {
        val waiting = failOnce()
        down = true
        answerUpload = CountDownLatch(1)
        runBlocking { List(20) { app.async { repository.retryQueuedWorkouts() } }.awaitAll() }
        await("the upload to start") { uploads == 2 }
        settle()
        answerUpload.countDown()

        await("the try to end") { retry()?.state == WorkInfo.State.SUCCEEDED }
        settle()
        assertEquals(2, uploads)
        assertEquals(1, queued())
        assertEquals(waiting, sync())
    }

    @Test
    fun `a try that is stopped leaves the workout to the sync`() {
        val waiting = failOnce()
        answerUpload = CountDownLatch(1)
        openApp()
        await("the upload to start") { uploads == 2 }

        WorkManager
            .getInstance(context)
            .cancelUniqueWork("queued-workout-retry")
            .result
            .get()
        settle()
        assertEquals(waiting, sync())
        assertEquals(1, queued())
        answerUpload.countDown()

        assertFalse(runBlocking { repository.syncQueuedWorkouts() })
        assertEquals(0, queued())
    }

    @Test
    fun `opening the app while the sync runs starts no other`() {
        startWorkManager()
        upload = """{"status":"parsed","activityId":"remote-1"}"""
        answerUpload = CountDownLatch(1)
        repository.requestQueuedWorkoutSync()
        await("the upload to start") { uploads == 1 }

        openApp()
        settle()
        assertNull(retry())
        answerUpload.countDown()

        await("the sync to end") { sync()?.state == WorkInfo.State.SUCCEEDED }
        assertEquals(1, uploads)
        assertEquals(0, queued())
    }

    @Test
    fun `opening the app during a sync from the feed sends nothing twice`() {
        val waiting = failOnce()
        answerUpload = CountDownLatch(1)
        val feed = app.async { repository.syncQueuedWorkouts() }
        await("the upload to start") { uploads == 2 }

        runBlocking { repository.retryQueuedWorkouts() }
        await("the try to start") { retry()?.state == WorkInfo.State.RUNNING }
        settle()
        answerUpload.countDown()

        assertFalse(runBlocking { feed.await() })
        await("the try to end") { retry()?.state == WorkInfo.State.SUCCEEDED }
        assertEquals(2, uploads)
        assertEquals(waiting, sync())
    }

    @Test
    fun `a failure of WorkManager does not reach the app`() {
        failOnce()
        WorkManagerImpl.getInstance(context).workDatabase.close()

        // Ends with the failure logged, rather than thrown.
        runBlocking { withTimeout(10_000) { repository.retryQueuedWorkoutsWhileShowing() } }

        assertEquals(1, queued())
        WorkManagerImpl.setDelegate(null)
    }

    @Test
    fun `a sync that starts during another sends nothing twice`() {
        startWorkManager()
        upload = """{"status":"parsed","activityId":"remote-1"}"""
        answerUpload = CountDownLatch(1)
        val feed = app.async { repository.syncQueuedWorkouts() }
        await("the upload to start") { uploads == 1 }

        repository.requestQueuedWorkoutSync()
        await("the other sync to start") { sync()?.state == WorkInfo.State.RUNNING }
        settle()
        answerUpload.countDown()

        assertFalse(runBlocking { feed.await() })
        await("the other sync to end") { sync()?.state == WorkInfo.State.SUCCEEDED }
        assertEquals(1, uploads)
    }

    @Test
    fun `each opening of the app tries an unreachable server once`() {
        val waiting = failOnce()
        down = true
        repeat(5) { opened ->
            val showing = openApp()
            await("try ${opened + 2}") { uploads == opened + 2 && retry()?.state == WorkInfo.State.SUCCEEDED }
            settle()
            runBlocking { showing.cancelAndJoin() }
            assertEquals(opened + 2, uploads)
        }
        assertEquals(1, queued())
        // Neither put off nor sped up.
        assertEquals(waiting, sync())
    }

    @Test
    fun `a workout that is refused is tried once each time the app is opened`() {
        val waiting = failOnce()
        refusal = MockResponse(code = 403, body = "<html>Blocked</html>")

        openApp()
        await("the reason") { runBlocking { failure() } != null }
        await("the try to end") { retry()?.state == WorkInfo.State.SUCCEEDED }
        settle()

        // The reason changed the queue, which starts no other try.
        assertEquals(2, uploads)
        assertEquals(1, queued())
        assertEquals(waiting, sync())
    }

    @Test
    fun `opening the app starts nothing without a workout to send`() {
        startWorkManager()
        runBlocking { dao.deleteQueuedWorkout(accountKey, "local-1") }

        openApp()
        settle()

        assertNull(sync())
        assertEquals(emptyList<String>(), requests)
    }

    // From Android 11 on, WorkManager remembers the network of the tests before.
    @Test
    @Config(sdk = [28])
    fun `without a network the sync keeps waiting for one`() {
        startWorkManager()
        online = false
        repository.requestQueuedWorkoutSync()
        val waiting = sync()!!

        runBlocking { repository.retryQueuedWorkouts() }

        assertNull(retry())
        assertEquals(waiting, sync())
        assertEquals(0, uploads)
    }

    @Test
    fun `a workout waits for its account to sign in again`() {
        val waiting = failOnce()
        val settings = SettingsRepository(context, SecureSessionStore(context))
        runBlocking { settings.setAccessToken(null) }
        openApp()
        settle()
        assertEquals(waiting, sync())
        assertEquals(1, uploads)

        runBlocking { settings.setSession("token", "user-1", "user") }

        await("the upload") { runBlocking { dao.queuedWorkouts(accountKey) }.isEmpty() }
        assertEquals(2, uploads)
    }

    @Test
    fun `a new workout does not wait for the next try of an older one`() {
        failOnce()
        assertFalse(runBlocking { repository.syncQueuedWorkouts() })
        assertEquals(WorkInfo.State.ENQUEUED, sync()?.state)
        openApp()
        settle()

        val next = folder.newFile("kondis-2.gpx").apply { writeText("<gpx/>") }
        runBlocking {
            dao.upsertQueuedWorkout(QueuedWorkoutEntity(accountKey, "local-2", next.path, "Lunch run", STARTED_AT))
        }
        repository.requestQueuedWorkoutSync()

        await("the upload") { queued() == 0 }
        assertEquals(3, uploads)
    }

    /** Lets the first try fail, and brings the server back while WorkManager waits to try again. */
    private fun failOnce(): WorkInfo {
        startWorkManager()
        down = true
        repository.requestQueuedWorkoutSync()
        await("the first try") { waitsToTryAgain() }
        settle()
        assertEquals(1, uploads)
        down = false
        upload = """{"status":"parsed","activityId":"remote-1"}"""
        return sync()!!
    }

    /** WorkManager as in the app, but time stands still, so a try that has to wait never comes by itself. */
    private fun startWorkManager() {
        val factory =
            object : WorkerFactory() {
                override fun createWorker(
                    appContext: Context,
                    workerClassName: String,
                    workerParameters: WorkerParameters,
                ) = WorkoutSyncWorker(appContext, workerParameters, repository)
            }
        WorkManagerImpl.setDelegate(
            WorkManagerImpl(context, Configuration.Builder().setWorkerFactory(factory).build()),
        )
    }

    private fun openApp() = app.launch { repository.retryQueuedWorkoutsWhileShowing() }

    private fun queued() = runBlocking { dao.queuedWorkouts(accountKey).size }

    /** The sync as WorkManager has it, or null if there never was one. */
    private fun sync() = work("queued-workout-sync")

    /** The try that opening the app starts, or null if there never was one. */
    private fun retry() = work("queued-workout-retry")

    private fun work(name: String): WorkInfo? =
        WorkManager
            .getInstance(context)
            .getWorkInfosForUniqueWork(name)
            .get()
            .singleOrNull()

    private fun waitsToTryAgain(): Boolean {
        val sync = sync() ?: return false
        return sync.state == WorkInfo.State.ENQUEUED && sync.runAttemptCount == 1
    }

    /** Gives everything that is due the time to happen. */
    private fun settle() =
        repeat(30) {
            shadowOf(Looper.getMainLooper()).idle()
            if (online) announceNetwork(context)
            Thread.sleep(10)
        }

    private fun await(
        what: String,
        done: () -> Boolean,
    ) {
        repeat(1_000) {
            shadowOf(Looper.getMainLooper()).idle()
            if (online) announceNetwork(context)
            if (done()) return
            Thread.sleep(10)
        }
        throw AssertionError("Waited too long for $what; $requests, ${sync()}, ${retry()}")
    }

    /** Fails the [slow] request, which the server has got by then, if the client's limits are too short for it. */
    private fun giveUpOnSlowAnswer(chain: Interceptor.Chain): Response {
        val response = chain.proceed(chain.request())
        val limit = minOf(chain.readTimeoutMillis(), chain.writeTimeoutMillis())
        if (requests.last() != slow || limit >= SLOW_ANSWER_MS) return response
        response.close()
        throw SocketTimeoutException("timeout")
    }

    private fun uploadAnswer(request: RecordedRequest): MockResponse {
        val firstWorkout = "local-1" in request.body!!.utf8()
        return refusal?.takeIf { firstWorkout } ?: MockResponse(code = 201, body = "{}")
    }

    private suspend fun queueSecondWorkout() {
        val file = folder.newFile("kondis-2.gpx").apply { writeText("<gpx/>") }
        dao.saveQueuedWorkout(
            ActivityEntity(accountKey, "local-2", LATER, "evening run", activity("local-2", "Evening run"), true),
            ActivityDetailEntity(accountKey, "local-2", activity("local-2", "Evening run"), 0),
            QueuedWorkoutEntity(accountKey, "local-2", file.path, "Evening run", LATER),
        )
    }

    private suspend fun failure() =
        repository
            .queuedWorkouts()
            .first()
            .single()
            .failure

    private fun activity(
        id: String,
        name: String?,
    ) = """{"id":"$id","sport":"run","name":${name?.let { "\"$it\"" }},"description":null,""" +
        """"excludeFromRankings":false,"startedAt":"$STARTED_AT","timezoneOffsetMinutes":0,"metrics":null,""" +
        """"createdAt":"$STARTED_AT","updatedAt":"$STARTED_AT","track":null,"analysis":null,""" +
        """"bestEfforts":null,"matchedRouteCount":null}"""

    private companion object {
        const val SLOW_ANSWER_MS = 30_000
        const val STARTED_AT = "2026-12-23T11:00:00Z"
        const val LATER = "2026-12-23T17:00:00Z"
    }
}

/** Tells WorkManager and others that listen that there is a network. Robolectric itself tells them nothing. */
internal fun announceNetwork(context: Context) {
    val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val network = connectivity.activeNetwork ?: return
    val capabilities = ShadowNetworkCapabilities.newInstance()
    shadowOf(capabilities).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    shadowOf(capabilities).addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    // NET_CAPABILITY_NOT_VCN_MANAGED, which the SDK hides and every ordinary network has.
    shadowOf(capabilities).addCapability(28)
    for (listener in shadowOf(connectivity).networkCallbacks.toList()) {
        listener.onCapabilitiesChanged(network, capabilities)
        listener.onBlockedStatusChanged(network, false)
    }
}
