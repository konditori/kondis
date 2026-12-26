package app.kondis.data

import android.app.Application
import android.net.Uri
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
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
import org.robolectric.annotation.Config
import java.io.File
import java.net.SocketTimeoutException
import java.util.Collections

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

    @Before
    fun setUp() =
        runTest {
            server.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        requests += "${request.method} ${request.url.encodedPath.removePrefix("/api/v1/")}"
                        return when (requests.last()) {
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
            val photos = listOf("a.jpg", "b.jpg").map { Uri.fromFile(folder.newFile(it).apply { writeText(it) }) }

            assertEquals(2, repository.uploadImages("remote-1", photos).size)

            assertEquals(2, requests.count { it == slow })
        }

    @Test
    fun `asking about a sent workout keeps the short limit`() =
        runTest {
            slow = "GET uploads"

            assertTrue(repository.syncQueuedWorkouts())

            assertEquals(1, requests.count { it == slow })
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
