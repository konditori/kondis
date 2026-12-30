package app.kondis.ui.detail

import android.graphics.Color
import android.graphics.Rect
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import app.kondis.MainActivity
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.local.ActivityDaoEntryPoint
import app.kondis.data.local.ActivityDetailEntity
import app.kondis.data.local.ActivityEntity
import app.kondis.data.settings.SettingsRepository
import app.kondis.ui.components.ROUTE_COLOR
import app.kondis.ui.components.StaticOsmRenderer
import dagger.hilt.android.EntryPointAccessors
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Polyline
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs

/**
 * An activity opened from the feed shows its map, its full-screen map and its splits, whether the server sends the
 * smaller answer this app asks for, is too old to know it, or cannot be reached and an earlier app stored the activity.
 * Until the server answers, the page shows what the feed has.
 */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 29)
class ActivityFromServerTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val tileServer = StaticOsmRenderer.tileServer
    private val server = MockWebServer()
    private val recordedTrackMaySend = CountDownLatch(1)

    /** Holds back the activity itself, until a test opens it. */
    @Volatile
    private var activityMaySend = CountDownLatch(0)

    /** The status the activity is answered with, when not the activity itself. */
    @Volatile
    private var refusal: Int? = null
    private var images = "[]"

    /** What the activity was asked for with. */
    private val queries = Collections.synchronizedList(mutableListOf<String?>())
    private var knowsSmallerAnswer = true
    private lateinit var device: UiDevice
    private lateinit var accountKey: String
    private var scenario: ActivityScenario<MainActivity>? = null

    @Before
    fun setUp() {
        // Before the app draws, as in OfflineWorkoutSyncTest.
        device = UiDevice.getInstance(instrumentation)
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) = answer(request)
            }
        server.start()
        val serverUrl = server.url("/").toString().trimEnd('/')
        StaticOsmRenderer.tileServer = serverUrl
        accountKey = "$serverUrl|$USER"
        runBlocking {
            SettingsRepository(context, SecureSessionStore(context)).apply {
                setServerUrl(serverUrl)
                setAccessToken("activity-test-token")
                setAccountId(USER)
            }
        }
    }

    @After
    fun tearDown() {
        recordedTrackMaySend.countDown()
        activityMaySend.countDown()
        scenario?.close()
        server.close()
        StaticOsmRenderer.tileServer = tileServer
    }

    @Test
    fun smallerAnswerShowsTheWholePage() {
        openActivity()
        val map = openMap()
        assertEquals("points before the recorded track is there", SIMPLIFIED_POINTS, map.points())
        recordedTrackMaySend.countDown()
        waitFor("the recorded track on the map") { map.points() == RECORDED_POINTS }
        closeMapAndCheckSplits()
        assertEquals(setOf("track=simplified&analysis=splits", "analysis=none"), queries.toSet())
    }

    @Test
    fun olderServerShowsTheWholePage() {
        knowsSmallerAnswer = false
        recordedTrackMaySend.countDown()
        openActivity()
        // The page may still have only the feed's copy as its map opens.
        val map = openMap()
        waitFor("every point on the map") { map.points() == RECORDED_POINTS }
        closeMapAndCheckSplits()
    }

    @Test
    fun feedCopyShowsBeforeTheServerAnswers() {
        activityMaySend = CountDownLatch(1)
        recordedTrackMaySend.countDown()
        openActivity()
        check(!device.hasObject(MORE_OPTIONS)) { "The feed's copy can be changed" }
        scrollTo(By.res("activity-detail-pending"))
        check(!device.hasObject(By.text("Splits"))) { "Splits before the server sent them" }
        activityMaySend.countDown()
        // On a slow emulator the app may have given up by now.
        device.findObject(TRY_AGAIN)?.click()
        checkSplits()
    }

    @Test
    fun feedCopyStaysWhenTheServerFailsUntilAnotherTryBringsTheRest() {
        recordedTrackMaySend.countDown()
        images = """[{"id":"photo","thumbnail":"photo.jpg","preview":"photo.jpg","original":"photo.jpg"}]"""
        refusal = 500
        openActivity()
        val before = headerBounds()
        assertEquals("the parts of the page's top that show", HEADER.toSet(), before.keys)
        scrollTo(TRY_AGAIN)
        check(!device.hasObject(MORE_OPTIONS)) { "The feed's copy can be changed" }

        // As when the phone is turned.
        scenario!!.recreate()
        scrollTo(TRY_AGAIN)

        refusal = null
        find(TRY_AGAIN).click()
        checkSplits()
        check(!device.hasObject(TRY_AGAIN)) { "Still an error beside the whole page" }
        scrollToTop(before)
        find(MORE_OPTIONS)
    }

    @Test
    fun feedCopyGoesWhenTheServerNoLongerHasTheActivity() {
        refusal = 500
        openActivity()
        scrollTo(TRY_AGAIN)
        refusal = 404
        find(TRY_AGAIN).click()
        check(device.wait(Until.gone(PAGE), 20_000)) { "The page of an activity that is gone still shows" }
        find(TRY_AGAIN)
        check(!device.hasObject(By.text(NAME))) { "The name of an activity that is gone still shows" }
    }

    @Test
    fun activityStoredByAnEarlierAppShowsTheWholePageOffline() {
        val dao = EntryPointAccessors.fromApplication(context, ActivityDaoEntryPoint::class.java).activityDao()
        runBlocking {
            dao.upsertActivities(listOf(ActivityEntity(accountKey, ID, STARTED_AT, "test run", feedActivity())))
            dao.upsertDetail(ActivityDetailEntity(accountKey, ID, wholeAnswer(), 0))
        }
        server.close()
        openActivity()
        assertEquals(RECORDED_POINTS, openMap().points())
        closeMapAndCheckSplits()
        assertEquals(emptyList<String?>(), queries.toList())
    }

    private fun openActivity() {
        scenario = ActivityScenario.launch(MainActivity::class.java)
        find(By.res("activity-card-$ID"), 30_000).click()
        val map = find(HEADER_MAP, 20_000).visibleBounds
        waitFor("the route on the page's map") { showsRoute(map) }
    }

    /** Opens the full-screen map from the page's map. */
    private fun openMap(): MapView {
        find(HEADER_MAP).click()
        find(CLOSE_MAP, 10_000)
        device.waitForIdle()
        var map: MapView? = null
        waitFor("the full-screen map") {
            onMain {
                map = WindowInspector.getGlobalWindowViews().firstNotNullOfOrNull(::mapIn)
                // The route is what is tested, not the map behind it.
                map?.setUseDataConnection(false)
            }
            map != null
        }
        waitFor("the route on the full-screen map") {
            showsRoute(Rect(0, 0, device.displayWidth, device.displayHeight))
        }
        return map!!
    }

    private fun closeMapAndCheckSplits() {
        find(CLOSE_MAP).click()
        check(device.wait(Until.gone(CLOSE_MAP), 10_000)) { "The full-screen map did not close" }
        checkSplits()
    }

    private fun checkSplits() {
        listOf("Splits", "151", "163").forEach { scrollTo(By.text(it)) }
    }

    private fun scrollTo(selector: BySelector) {
        val list = find(PAGE)
        var swipes = 0
        while (!device.wait(Until.hasObject(selector), 1_000)) {
            check(swipes++ < 12) { "$selector did not appear on the page" }
            val bounds = list.visibleBounds
            device.swipe(bounds.centerX(), bounds.centerY(), bounds.centerX(), bounds.top + 24, 20)
        }
        // A tap on a list that still glides stops it, and does nothing else.
        waitFor("the page to stand still") {
            val before = boundsOf(selector)
            SystemClock.sleep(200)
            before != null && before == boundsOf(selector)
        }
    }

    /** Scrolls back up until the page's top stands as [before]. */
    private fun scrollToTop(before: Map<BySelector, Rect>) {
        var swipes = 0
        while (headerBounds() != before) {
            check(swipes++ < 12) { "The page's top stood as ${before.values}, and now as ${headerBounds().values}" }
            val bounds = find(PAGE).visibleBounds
            device.swipe(bounds.centerX(), bounds.centerY(), bounds.centerX(), bounds.bottom - 24, 20)
            device.waitForIdle()
        }
    }

    /** Where the parts of the page's top stand, of those that show. */
    private fun headerBounds(): Map<BySelector, Rect> =
        HEADER
            .mapNotNull { part -> boundsOf(part)?.let { part to it } }
            .toMap()

    private fun boundsOf(selector: BySelector): Rect? =
        try {
            device.findObject(selector)?.visibleBounds
        } catch (_: StaleObjectException) {
            // It was drawn anew in between.
            null
        }

    private fun find(
        selector: BySelector,
        timeout: Long = 5_000,
    ) = device.wait(Until.findObject(selector), timeout) ?: error("$selector did not appear; asked for $queries")

    private fun waitFor(
        what: String,
        condition: () -> Boolean,
    ) {
        val deadline = SystemClock.uptimeMillis() + 20_000
        while (!condition()) {
            check(SystemClock.uptimeMillis() < deadline) { "Waited in vain for $what; asked for $queries" }
            SystemClock.sleep(100)
        }
    }

    private fun onMain(action: () -> Unit) = instrumentation.runOnMainSync(action)

    private fun MapView.points(): Int {
        var points = 0
        onMain {
            points =
                overlays
                    .filterIsInstance<Polyline>()
                    .single()
                    .actualPoints.size
        }
        return points
    }

    private fun mapIn(view: View): MapView? =
        when (view) {
            is MapView -> view
            is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { mapIn(view.getChildAt(it)) }
            else -> null
        }

    /** Whether the route's line is drawn in [area] of the screen. */
    private fun showsRoute(area: Rect): Boolean {
        val screen = instrumentation.uiAutomation.takeScreenshot() ?: return false
        val pixels = IntArray(area.width() * area.height())
        screen.getPixels(pixels, 0, area.width(), area.left, area.top, area.width(), area.height())
        screen.recycle()
        return pixels.count { it.isRouteColor() } > 100
    }

    private fun Int.isRouteColor() =
        abs(Color.red(this) - Color.red(ROUTE_COLOR)) < 10 &&
            abs(Color.green(this) - Color.green(ROUTE_COLOR)) < 10 &&
            abs(Color.blue(this) - Color.blue(ROUTE_COLOR)) < 10

    private fun answer(request: RecordedRequest): MockResponse =
        when (request.url.encodedPath) {
            "/api/v1/auth/me" -> {
                ok("""{"id":"$USER","email":"t@example.com","firstName":"Ada","lastName":"Test","role":"user"}""")
            }

            "/api/v1/feed" -> {
                ok("""{"activities":[${feedActivity()}],"nextCursor":null,"total":1}""")
            }

            "/api/v1/activities/$ID" -> {
                queries += request.url.encodedQuery
                val whole = !knowsSmallerAnswer
                val recorded = request.url.queryParameter("track") != "simplified"
                if (recorded) recordedTrackMaySend.await(60, TimeUnit.SECONDS)
                activityMaySend.await(60, TimeUnit.SECONDS)
                val status = refusal
                when {
                    status != null -> MockResponse.Builder().code(status).build()
                    whole -> ok(wholeAnswer())
                    recorded -> ok(activity(RECORDED, analysis = "null"))
                    else -> ok(activity(SIMPLIFIED, analysis = """{"splits":$SPLITS,"profile":[],"route":[]}"""))
                }
            }

            else -> {
                MockResponse.Builder().code(404).build()
            }
        }

    private fun ok(body: String) = MockResponse.Builder().body(body).build()

    private fun feedActivity() = activity(SIMPLIFIED, analysis = "null")

    /** The answer without `track` and `analysis`, which an older server always sends and an earlier app stored. */
    private fun wholeAnswer() =
        activity(
            RECORDED,
            analysis =
                """{"splits":$SPLITS,"profile":[{"distance":0,"time":0,"altitude":3,"heartRate":null}],""" +
                    """"route":[{"time":0,"coordinate":[18.0,56.0]}]}""",
        )

    private fun activity(
        track: String,
        analysis: String,
    ) = """
        {"id":"$ID","uploadId":"$ID","sport":"run","name":"$NAME","description":null,
        "excludeFromRankings":false,"startedAt":"$STARTED_AT","timezoneOffsetMinutes":0,
        "metrics":{"elapsedTime":620.0,"movingTime":620.0,"distance":2000.0,"elevationGain":null,
        "elevationLoss":null,"avgSpeed":3.2,"maxSpeed":null,"avgHr":157,"maxHr":null,"avgCadence":null,
        "maxCadence":null,"avgPower":null,"maxPower":null,"normalizedPower":null,"calories":null},
        "createdAt":"$STARTED_AT","updatedAt":"$STARTED_AT","userId":"$USER","topBestEfforts":null,
        "track":{"type":"LineString","coordinates":$track},"analysis":$analysis,"heatmapRoute":null,
        "bestEfforts":null,"matchedRouteCount":null,"images":$images}
        """.trimIndent()

    private companion object {
        const val USER = "activity-test-user"
        const val ID = "activity-from-server"
        const val NAME = "Activity test run"
        const val STARTED_AT = "2026-03-01T07:00:00Z"
        const val SIMPLIFIED_POINTS = 2
        const val RECORDED_POINTS = 101

        /** The same straight line, with its ends only and with every point. */
        const val SIMPLIFIED = "[[18.0,56.0],[18.02,56.01]]"
        val RECORDED = List(RECORDED_POINTS) { "[${18 + it * 0.0002},${56 + it * 0.0001}]" }.toString()

        /** The heart rates stand nowhere else on the page. */
        const val SPLITS =
            """[{"distance":1000.0,"elapsedTime":300.0,"startTime":0.0,"endTime":300.0,""" +
                """"avgHr":151,"elevationChange":2.0},""" +
                """{"distance":1000.0,"elapsedTime":320.0,"startTime":300.0,"endTime":620.0,""" +
                """"avgHr":163,"elevationChange":-2.0}]"""

        val PAGE: BySelector = By.res("activity-detail-list")
        val MORE_OPTIONS: BySelector = By.res("activity-more-options")
        val TRY_AGAIN: BySelector = By.text("Try again")
        val HEADER_MAP: BySelector =
            By.descContains("Activity route map").hasAncestor(PAGE)
        val CLOSE_MAP: BySelector = By.desc("Back to activity")

        /** What stands at the top of the page, down to its title. */
        val HEADER = listOf(HEADER_MAP, By.desc("Open activity photos"), By.text(NAME))
    }
}
