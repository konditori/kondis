package app.kondis.sync

import android.util.Log
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import app.kondis.MainActivity
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.local.ActivityDao
import app.kondis.data.local.ActivityDaoEntryPoint
import app.kondis.data.local.ActivityDetailEntity
import app.kondis.data.local.ActivityEntity
import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.data.settings.SettingsRepository
import dagger.hilt.android.EntryPointAccessors
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Headers
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class OfflineWorkoutSyncTest {
    private lateinit var device: UiDevice
    private lateinit var server: MockWebServer
    private lateinit var activityDao: ActivityDao
    private lateinit var scenario: ActivityScenario<MainActivity>
    private val remoteId = "remote-sync-test-activity"
    private val deleteId = "zzzz-remote-delete-test-activity"
    private val startedAt = Instant.now().toString()
    private lateinit var accountKey: String

    @Before
    fun setUp() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        // UiAutomator reads the screen through accessibility. Connect it before the app draws, so Compose
        // starts with accessibility already on instead of having to notice it switch on mid-test. When the
        // app misses that, UiAutomator sees none of its nodes.
        device = UiDevice.getInstance(instrumentation)
        server = MockWebServer()
        server.dispatcher = apiDispatcher()
        server.start()
        val serverUrl = server.url("/").toString().trimEnd('/')
        accountKey = "$serverUrl|offline-sync-test-user"
        runBlocking {
            SettingsRepository(context, SecureSessionStore(context)).apply {
                setServerUrl(serverUrl)
                setAccessToken("offline-sync-test-token")
                setAccountId("offline-sync-test-user")
            }
        }

        activityDao =
            EntryPointAccessors
                .fromApplication(context, ActivityDaoEntryPoint::class.java)
                .activityDao()
        val file =
            File(context.filesDir, "recordings/sync-test.gpx").apply {
                parentFile?.mkdirs()
                writeText("<gpx version=\"1.1\"><trk><trkseg><trkpt lat=\"57.7\" lon=\"11.9\"/></trkseg></trk></gpx>")
            }
        runBlocking {
            activityDao.saveQueuedWorkout(
                activity = localActivityEntity(),
                detail = localDetailEntity(),
                workout =
                    QueuedWorkoutEntity(
                        accountKey,
                        "local-sync-test",
                        file.absolutePath,
                        "Offline test run",
                        startedAt,
                    ),
            )
            activityDao.upsertActivities(listOf(remoteActivityEntity()))
            activityDao.upsertDetail(
                ActivityDetailEntity(accountKey, deleteId, deleteDetailJson(), System.currentTimeMillis()),
            )
        }
        scenario = ActivityScenario.launch(MainActivity::class.java)
    }

    @After
    fun tearDown() {
        if (::scenario.isInitialized) scenario.close()
        server.close()
    }

    @Test
    fun queuedWorkoutSurvivesInLocalFeedAndSyncsToServer() {
        waitForSyncButton()
        val localActivity = runBlocking { activityDao.activity(accountKey, "local-sync-test") }
        check(localActivity?.isLocal == true) {
            "Local activity was not retained in storage; server requests=${server.requestCount}"
        }
        scrollToActivity("local-sync-test")

        check(device.wait(Until.hasObject(By.res("sync-now")), 5_000)) {
            "Sync button disappeared while inspecting the local activity"
        }
        device.findObject(By.res("sync-now")).click()
        check(device.wait(Until.hasObject(By.res("sync-complete")), 45_000)) {
            "Sync did not complete; server requests=${server.requestCount}"
        }

        var upload: RecordedRequest? = null
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (upload == null && System.nanoTime() < deadline) {
            val request = server.takeRequest(1, TimeUnit.SECONDS) ?: continue
            if (request.method == "POST" && request.url.encodedPath == "/api/v1/upload/activity") upload = request
        }
        check(upload != null) { "No upload request received" }
        check(device.hasObject(By.res("sync-complete"))) {
            "Sync completion indicator disappeared; server requests=${server.requestCount}"
        }

        runBlocking { check(activityDao.queuedWorkouts(accountKey).isEmpty()) }
    }

    @Test
    fun deletingActivityReturnsToFeed() {
        waitForSyncButton()
        scrollToActivity(deleteId)
        val deleteActivity = device.findObject(By.res("activity-card-$deleteId"))
        val deleteActivityBounds = deleteActivity.visibleBounds
        device.click(deleteActivityBounds.centerX(), deleteActivityBounds.centerY())
        check(device.wait(Until.hasObject(By.res("activity-more-options")), 5_000))
        device.findObject(By.res("activity-more-options")).click()
        val editMenuItem = By.res("activity-edit")
        val editMenuText = By.text("Edit")
        check(
            device.wait(Until.hasObject(editMenuItem), 5_000) ||
                device.wait(Until.hasObject(editMenuText), 5_000),
        ) {
            "Activity options menu did not show edit action"
        }
        device.findObject(if (device.hasObject(editMenuItem)) editMenuItem else editMenuText).click()
        swipeUntilVisible("activity-detail-list", "activity-editor")
        swipeUntilVisible("activity-detail-list", "activity-delete")
        // UiObject2.click waits for the Compose semantics node to settle before tapping it. A raw
        // coordinate tap here can race the LazyColumn scroll that brought the button onscreen.
        device.findObject(By.res("activity-delete")).click()
        check(device.wait(Until.hasObject(By.res("delete-activity-dialog")), 10_000)) {
            "Delete confirmation did not appear after tapping the delete action"
        }

        device.findObject(By.res("delete-activity-confirm")).click()
        check(device.wait(Until.gone(By.res("delete-activity-dialog")), 10_000))
        check(device.wait(Until.hasObject(By.res("activities-feed")), 10_000))

        var deleteRequest: RecordedRequest? = null
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (deleteRequest == null && System.nanoTime() < deadline) {
            val request = server.takeRequest(1, TimeUnit.SECONDS) ?: continue
            if (request.method == "DELETE" && request.url.encodedPath == "/api/v1/activities/$deleteId") {
                deleteRequest = request
            }
        }
        check(deleteRequest != null) { "No delete request received" }
    }

    private fun waitForSyncButton() {
        if (device.wait(Until.hasObject(By.res("sync-now")), 30_000)) return
        // Say whether the workout was still queued and what UiAutomator could see, so a failure on CI can
        // be told apart from a sync bug.
        val hierarchy = ByteArrayOutputStream().also { device.dumpWindowHierarchy(it) }.toString()
        hierarchy.lineSequence().forEach { Log.i(TAG, it) }
        val queued = runBlocking { activityDao.queuedWorkouts(accountKey).size }
        error(
            "Sync button did not appear; queued workouts=$queued, server requests=${server.requestCount}, " +
                "window hierarchy logged under $TAG",
        )
    }

    private fun scrollToActivity(id: String) = swipeUntilVisible("activities-list", "activity-card-$id")

    private fun swipeUntilVisible(
        containerTag: String,
        targetTag: String,
    ) {
        val selector = By.res(targetTag)
        val list =
            device.wait(Until.findObject(By.res(containerTag)), 5_000)
                ?: error("Scrollable container $containerTag did not appear")
        repeat(12) {
            if (device.wait(Until.hasObject(selector), 1_000)) return
            val bounds = list.visibleBounds
            device.swipe(
                bounds.centerX(),
                bounds.bottom - 24,
                bounds.centerX(),
                bounds.top + 24,
                20,
            )
        }
        error("UI element $targetTag did not appear; server requests=${server.requestCount}")
    }

    private fun apiDispatcher() =
        object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                when {
                    request.method == "GET" && request.url.encodedPath == "/api/v1/auth/me" -> {
                        response(
                            200,
                            """{"id":"offline-sync-test-user","email":"test@example.com",""" +
                                """"firstName":"Offline","lastName":"Test","role":"user"}""",
                        )
                    }

                    request.method == "POST" && request.url.encodedPath == "/api/v1/upload/activity" -> {
                        response(201, "{\"byteSize\":128,\"queued\":true}")
                    }

                    request.method == "PUT" && request.url.encodedPath == "/api/v1/activities/$remoteId" -> {
                        response(200, activityJson(remoteId, "Offline test run", startedAt, startedAt))
                    }

                    request.method == "DELETE" && request.url.encodedPath == "/api/v1/activities/$deleteId" -> {
                        response(204, "")
                    }

                    request.method == "GET" && request.url.encodedPath == "/api/v1/feed" -> {
                        response(200, activityPageJson())
                    }

                    request.method == "GET" && request.url.query == "limit=50" -> {
                        response(200, activityPageJson())
                    }

                    request.method == "GET" && request.url.encodedPath == "/api/v1/activities/$remoteId" -> {
                        response(200, activityDetailJson())
                    }

                    request.method == "GET" && request.url.encodedPath == "/api/v1/activities/$deleteId" -> {
                        response(200, deleteDetailJson())
                    }

                    else -> {
                        response(404, "")
                    }
                }
        }

    private fun response(
        code: Int,
        body: String,
    ) = MockResponse(code, Headers.Builder().build(), body)

    private fun localActivityEntity() =
        ActivityEntity(
            accountKey = accountKey,
            id = "local-sync-test",
            startedAt = startedAt,
            searchableText = "offline test run run",
            payload = localActivityJson(),
            isLocal = true,
        )

    private fun localDetailEntity() =
        ActivityDetailEntity(accountKey, "local-sync-test", localDetailJson(), System.currentTimeMillis())

    private fun localActivityJson() =
        activityJson(
            id = "local-sync-test",
            name = "Offline test run",
            createdAt = startedAt,
            updatedAt = startedAt,
        )

    private fun localDetailJson() = activityDetailJson("local-sync-test", "Offline test run")

    private fun activityPageJson() =
        """{"activities":[${activityJson(
            remoteId,
            "Offline test run",
            startedAt,
            startedAt,
        )},${activityJson(
            deleteId,
            "Delete test run",
            startedAt,
            startedAt,
        )}],"nextCursor":null,"total":2}"""

    private fun remoteActivityEntity() =
        ActivityEntity(
            accountKey = accountKey,
            id = deleteId,
            startedAt = startedAt,
            searchableText = "delete test run run",
            payload = activityJson(deleteId, "Delete test run", startedAt, startedAt),
            isLocal = false,
        )

    private fun deleteDetailJson() = activityDetailJson(deleteId, "Delete test run")

    private fun activityDetailJson(
        id: String = remoteId,
        name: String = "Offline test run",
    ) =
        """{"id":"$id","uploadId":"$id","sport":"run","name":"$name","description":null,"excludeFromRankings":false,"startedAt":"$startedAt","timezoneOffsetMinutes":0,"metrics":{"elapsedTime":60.0,"movingTime":60.0,"distance":1000.0,"elevationGain":null,"elevationLoss":null,"avgSpeed":16.6,"maxSpeed":null,"avgHr":null,"maxHr":null,"avgCadence":null,"maxCadence":null,"avgPower":null,"maxPower":null,"normalizedPower":null,"calories":null},"createdAt":"$startedAt","updatedAt":"$startedAt","track":{"type":"LineString","coordinates":[[11.9,57.7],[11.91,57.71]]},"analysis":null,"bestEfforts":null,"matchedRouteCount":null}"""

    private fun activityJson(
        id: String,
        name: String,
        createdAt: String,
        updatedAt: String,
    ) =
        """{"id":"$id","uploadId":"$id","sport":"run","name":"$name","description":null,"excludeFromRankings":false,"startedAt":"$startedAt","timezoneOffsetMinutes":0,"metrics":{"elapsedTime":60.0,"movingTime":60.0,"distance":1000.0,"elevationGain":null,"elevationLoss":null,"avgSpeed":16.6,"maxSpeed":null,"avgHr":null,"maxHr":null,"avgCadence":null,"maxCadence":null,"avgPower":null,"maxPower":null,"normalizedPower":null,"calories":null},"createdAt":"$createdAt","updatedAt":"$updatedAt","topBestEfforts":null,"track":{"type":"LineString","coordinates":[[11.9,57.7],[11.91,57.71]]}}"""

    private companion object {
        const val TAG = "OfflineWorkoutSyncTest"
    }
}
