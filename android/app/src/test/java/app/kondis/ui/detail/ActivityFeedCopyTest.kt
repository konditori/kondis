package app.kondis.ui.detail

import android.app.Application
import android.net.ConnectivityManager
import android.view.View
import android.view.ViewGroup
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import app.kondis.model.Activity
import app.kondis.model.ActivityAnalysis
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityImage
import app.kondis.model.ActivityMetrics
import app.kondis.model.ActivityPage
import app.kondis.model.ActivitySplit
import app.kondis.model.ActivityUpdate
import app.kondis.model.Coordinates
import app.kondis.model.LikeState
import app.kondis.model.SocialUser
import app.kondis.model.Track
import app.kondis.model.UnitSystem
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import app.kondis.strength.StrengthSummary
import app.kondis.strength.StrengthSummaryLift
import app.kondis.strength.StrengthSummarySet
import app.kondis.takeout.TakeoutDocuments
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.StaticOsmRenderer
import app.kondis.ui.theme.KondisTheme
import app.kondis.video.ActivityVideoUploads
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Polyline
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

private val card =
    Activity(
        id = "a",
        sport = "run",
        name = "From the feed",
        description = "Short",
        excludeFromRankings = false,
        tags = listOf("workout"),
        startedAt = "2026-12-20T10:00:00Z",
        timezoneOffsetMinutes = 60,
        metrics =
            ActivityMetrics(
                elapsedTime = 620.0,
                movingTime = 620.0,
                distance = 2_000.0,
                elevationGain = null,
                elevationLoss = null,
                avgSpeed = 3.2,
                maxSpeed = null,
                avgHr = null,
                maxHr = null,
                avgCadence = null,
                maxCadence = null,
                avgPower = null,
                maxPower = null,
                normalizedPower = null,
                calories = null,
            ),
        createdAt = "2026-12-20T11:00:00Z",
        updatedAt = "2026-12-20T11:00:00Z",
        likeCount = 2,
        commentCount = 1,
    )

private val detail =
    card.withoutDetail().copy(
        name = "From the server",
        description = "The whole story",
        analysis = ActivityAnalysis(List(12) { split(it * 300.0) }),
    )

private const val UPDATED = """{"type":"activity.updated","activity":{"id":"a"}}"""

private val simplified = Track("LineString", listOf(listOf(18.0, 59.0), listOf(18.1, 59.1)))
private val recorded = Track("LineString", List(101) { listOf(18.0 + it * 0.001, 59.0 + it * 0.001) })
private val photos = listOf(ActivityImage("one", preview = "one.jpg"), ActivityImage("two", preview = "two.jpg"))

private fun lift(name: String) = StrengthSummaryLift(name, name, "barbell", sets = listOf(StrengthSummarySet(100.0, 5)))

private fun split(start: Double) = ActivitySplit(1_000.0, 300.0, start, start + 300, null, null)

/** What an activity that was never opened shows while its server is still answering. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityFeedCopyTest {
    private val server = RealtimeTestServer()

    @Volatile
    private var heldTable = "activities"
    private val database =
        Room
            .inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java)
            .setQueryCallback({ sql, _ -> if (sql.startsWith("SELECT * FROM $heldTable ")) holdQuery() }, Runnable::run)
            .build()

    /** Set to hold the next query of [heldTable], until [queryMayGoOn]. */
    @Volatile
    private var queryHeld: CountDownLatch? = null
    private val queryMayGoOn = CountDownLatch(1)
    private val viewModels = ViewModelStore()

    @Volatile
    private var answerMaySend = CountDownLatch(1)

    /** The activity as the feed has it. */
    @Volatile
    private var feedCard = card
    private var screen: Job? = null

    /** What the server says about the activity, or null when it says there is none. */
    @Volatile
    private var answer: ActivityDetail? = detail

    private val activities =
        ActivityRepository(
            server.context,
            database.activityDao(),
            server.apiFactory,
            server.settings,
            server.json,
            ImageLoader(server.context, server.apiFactory, server.settings),
        )

    init {
        server.api = { method, path ->
            when ("$method $path") {
                "GET /api/v1/feed" -> {
                    server.json.encodeToString(ActivityPage.serializer(), ActivityPage(listOf(feedCard), null, 1))
                }

                "GET /api/v1/activities/a" -> {
                    answerMaySend.await(20, TimeUnit.SECONDS)
                    answer?.let { server.json.encodeToString(ActivityDetail.serializer(), it) }
                }

                "PUT /api/v1/activities/a/like" -> {
                    server.json.encodeToString(LikeState.serializer(), LikeState(true, 3))
                }

                else -> {
                    null
                }
            }
        }
        runBlocking { activities.refresh() }
    }

    private fun holdQuery() {
        val held = queryHeld ?: return
        held.countDown()
        queryMayGoOn.await(30, TimeUnit.SECONDS)
    }

    @After
    fun tearDown() {
        answerMaySend.countDown()
        queryMayGoOn.countDown()
        screen?.cancel()
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun open(id: String = "a"): ActivityDetailViewModel {
        val strength =
            StrengthRepository(
                database,
                server.apiFactory,
                server.settings,
                StrengthNotifications(server.context),
                DeviceLocation(server.context),
                server.context,
            )
        val videos =
            ActivityVideoUploads(server.settings, server.apiFactory, TakeoutDocuments(server.context), activities)
        return ActivityDetailViewModel(activities, server.events, strength, videos).also { activity ->
            viewModels.put("activity", activity)
            activity.load(id)
            screen = CoroutineScope(Dispatchers.Main.immediate).launch { activity.state.collect {} }
        }
    }

    private fun openedOnFeedCopy() =
        open().also { activity -> server.await("the feed's copy") { activity.state.value.feedCopy != null } }

    @Test
    fun `the feed's copy shows until the detail is there and is never stored as one`() {
        val activity = openedOnFeedCopy()
        assertEquals(card, activity.state.value.feedCopy)
        assertNull(activity.state.value.activity)
        assertEquals(false, activity.state.value.isOwner)
        assertNull(runBlocking { database.activityDao().detail(server.accountKey, "a") })

        answerMaySend.countDown()
        server.await("the detail") { activity.state.value.activity == detail }
        assertNull(activity.state.value.feedCopy)
        assertEquals(1, server.count("GET /api/v1/activities/a"))
    }

    @Test
    fun `a stored detail shows without the feed's copy before it`() {
        answerMaySend.countDown()
        runBlocking { activities.refreshDetail("a") }
        val activity = open()
        val copies = mutableListOf<Activity?>()
        val watching =
            CoroutineScope(Dispatchers.Main.immediate).launch { activity.state.collect { copies += it.feedCopy } }
        server.await("the detail") { activity.state.value.activity == detail }
        server.settle()
        watching.cancel()
        assertEquals(setOf<Activity?>(null), copies.toSet())
    }

    @Test
    fun `an activity the server no longer has shows only the error`() {
        answer = null
        val activity = openedOnFeedCopy()
        answerMaySend.countDown()
        server.await("the failure") { activity.state.value.errorMessage != null }
        server.settle()
        assertNull(activity.state.value.feedCopy)
        // Nor does a change to the feed bring it back.
        runBlocking { activities.applyLikeCount("a", 9) }
        server.settle()
        assertNull(activity.state.value.feedCopy)

        answer = detail
        activity.refresh()
        server.await("the detail") { activity.state.value.activity == detail }
    }

    @Test
    fun `when the answer cannot be had the feed's copy stays beside the error, and another try brings the detail`() {
        val answers = server.api
        server.api = { method, path -> if (path == "/api/v1/activities/a") "no json" else answers(method, path) }
        val activity = openedOnFeedCopy()
        server.await("the failure") { activity.state.value.errorMessage != null }
        server.settle()
        assertEquals(card, activity.state.value.feedCopy)

        server.api = answers
        answerMaySend.countDown()
        activity.refresh()
        server.await("the detail") { activity.state.value.activity == detail }
        assertNull(activity.state.value.errorMessage)
    }

    @Test
    fun `an activity the feed does not have shows nothing before its detail`() {
        runBlocking { database.activityDao().clearRemoteActivities(server.accountKey) }
        val activity = open()
        server.settle()
        assertNull(activity.state.value.feedCopy)
        assertNull(activity.state.value.activity)
        answerMaySend.countDown()
        server.await("the detail") { activity.state.value.activity == detail }
    }

    @Test
    fun `the feed's copy stays when the feed drops it, but not for another account`() {
        val activity = openedOnFeedCopy()
        runBlocking { database.activityDao().clearRemoteActivities(server.accountKey) }
        server.settle()
        assertNotNull(activity.state.value.feedCopy)
        runBlocking { server.settings.setSession(server.token, "user-2", "user") }
        server.await("no copy") { activity.state.value.feedCopy == null }
        server.settle()
        assertNull(activity.state.value.feedCopy)
        assertNull(activity.state.value.activity)
    }

    @Test
    fun `another account does not wait for the database to take the feed's copy away`() {
        val activity = openedOnFeedCopy()
        val held = CountDownLatch(1)
        queryHeld = held
        runBlocking { database.activityDao().clearRemoteActivities(server.accountKey) }
        assertTrue(held.await(10, TimeUnit.SECONDS))
        runBlocking { server.settings.setSession(server.token, "user-2", "user") }
        server.await("no copy") { activity.state.value.feedCopy == null }

        // Nor does the answer to the old query bring it back.
        queryMayGoOn.countDown()
        server.settle()
        assertNull(activity.state.value.feedCopy)
    }

    @Test
    fun `another account does not wait for the database to take the detail away`() {
        answerMaySend.countDown()
        val activity = open()
        server.await("the detail") { activity.state.value.activity == detail }
        server.settle()
        val dao = database.activityDao()
        val row = runBlocking { checkNotNull(dao.detail(server.accountKey, "a")) }
        answer = null

        val held = CountDownLatch(1)
        heldTable = "activity_details"
        queryHeld = held
        // Room looks again when any activity's detail is stored.
        runBlocking { dao.upsertDetail(row.copy(id = "b")) }
        assertTrue(held.await(10, TimeUnit.SECONDS))
        runBlocking { server.settings.setSession(server.token, "user-2", "user") }
        server.await("no detail") { activity.state.value.activity == null }

        // Nor does the answer to the old query bring it back.
        queryMayGoOn.countDown()
        server.settle()
        assertNull(activity.state.value.activity)
    }

    @Test
    fun `a recording that was open while it was sent goes with its account`() {
        answerMaySend.countDown()
        runBlocking { activities.refreshDetail("a") }
        val dao = database.activityDao()
        // The phone's own copy names the server's activity once it is sent.
        runBlocking { dao.upsertDetail(checkNotNull(dao.detail(server.accountKey, "a")).copy(id = "local-1")) }
        val activity = open("local-1")
        server.await("the detail") { activity.state.value.activity == detail }
        server.settle()
        answer = null
        runBlocking { server.settings.setSession(server.token, "user-2", "user") }
        server.await("no detail") { activity.state.value.activity == null }
    }

    @Test
    fun `a change on the server while the first answer is awaited brings the detail`() {
        val activity = openedOnFeedCopy()
        val answers = server.api
        server.api = { method, path ->
            if (path == "/api/v1/activities/a") {
                server.json.encodeToString(ActivityDetail.serializer(), detail)
            } else {
                answers(method, path)
            }
        }
        server.await("the connection") { server.sockets.size == 1 }
        server.send(UPDATED)
        server.await("the detail") { activity.state.value.activity == detail }
        assertNull(activity.state.value.feedCopy)
    }

    @Test
    fun `an activity deleted while the first answer is awaited goes at once`() {
        val activity = openedOnFeedCopy()
        val answers = server.api
        server.api = { method, path -> if (path == "/api/v1/activities/a") null else answers(method, path) }
        server.await("the connection") { server.sockets.size == 1 }
        server.send(UPDATED)
        server.await("no copy") { activity.state.value.feedCopy == null }

        answer = null
        answerMaySend.countDown()
        server.await("the failure") { activity.state.value.errorMessage != null }
        server.settle()
        assertNull(activity.state.value.feedCopy)
    }

    @Test
    fun `someone's like before the detail is there brings the count and leaves the heart`() {
        val activity = openedOnFeedCopy()
        server.await("the connection") { server.sockets.size == 1 }
        server.send("""{"type":"activity.like.updated","activity":{"id":"a","likeCount":7}}""")
        server.await("the count") {
            activity.state.value.feedCopy
                ?.let { it.viewerLiked to it.likeCount } == false to 7
        }
    }

    @Test
    fun `only the detail says whose activity it is`() {
        for ((owner, own) in listOf("user-1" to true, "user-2" to false)) {
            runBlocking {
                database.activityDao().deleteDetail(server.accountKey, "a")
                database.activityDao().clearRemoteActivities(server.accountKey)
            }
            feedCard = card.copy(userId = owner)
            answer = detail.copy(userId = owner)
            answerMaySend = CountDownLatch(1)
            runBlocking { activities.refresh() }
            val activity = openedOnFeedCopy()
            server.await("the account") { activity.state.value.ownId == "user-1" }
            assertEquals(
                owner,
                activity.state.value.feedCopy
                    ?.userId,
            )
            assertEquals(false, activity.state.value.isOwner)
            answerMaySend.countDown()
            server.await("the detail") { activity.state.value.activity != null }
            assertEquals(own, activity.state.value.isOwner)
        }
    }

    @Test
    fun `a like before the detail is there shows at once and goes back if it fails`() {
        val answers = server.api
        val likeAsked = CountDownLatch(1)
        val likeMayFail = CountDownLatch(1)
        server.api = { method, path ->
            if (path.endsWith("/like")) {
                likeAsked.countDown()
                likeMayFail.await(20, TimeUnit.SECONDS)
                null
            } else {
                answers(method, path)
            }
        }
        val activity = openedOnFeedCopy()
        activity.setLiked(true)
        server.await("the like's request") { likeAsked.count == 0L }
        server.await("the like on its way") {
            activity.state.value.feedCopy
                ?.let { it.viewerLiked to it.likeCount } == true to 3
        }

        likeMayFail.countDown()
        server.await("the failure") { activity.state.value.mutationError != null }
        server.await("the feed's copy as it was") { activity.state.value.feedCopy == card }
    }

    @Test
    fun `a like before the detail is there shows and stays`() {
        val activity = openedOnFeedCopy()
        activity.setLiked(true)
        server.await("the like") {
            activity.state.value.feedCopy
                ?.let { it.viewerLiked to it.likeCount } == true to 3
        }
        answerMaySend.countDown()
        server.await("the detail") { activity.state.value.activity == detail.copy(viewerLiked = true, likeCount = 3) }
    }
}

/** The activity's page while it has only the feed's copy. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityFeedCopyScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private var state by mutableStateOf(DetailUiState(feedCopy = card))
    private var refreshes = 0
    private var recordedTracks = 0
    private val updates = mutableListOf<ActivityUpdate>()

    /** What the page asked for besides, in order. */
    private val asked = mutableListOf<String>()
    private val tileServer = StaticOsmRenderer.tileServer

    @Before
    fun stayOffline() {
        StaticOsmRenderer.tileServer = "http://127.0.0.1:1"
        val connectivity =
            ApplicationProvider.getApplicationContext<Application>().getSystemService(ConnectivityManager::class.java)
        shadowOf(connectivity).setActiveNetworkInfo(null)
    }

    @After
    fun tearDown() {
        StaticOsmRenderer.tileServer = tileServer
    }

    private fun show() = compose.setContent { Page() }

    @Composable
    private fun Page() =
        KondisTheme(darkTheme = false) {
            ActivityDetailScreen(
                state = state,
                units = UnitSystem.Metric,
                onBack = { asked += "back" },
                onMatchedRoutes = {},
                onBestEfforts = { _, _ -> },
                onDiscussion = { asked += "discussion of $it" },
                onDeleted = {},
                onUpdate = { update, _ -> updates += update },
                onDelete = {},
                onRefresh = { refreshes++ },
                onLike = { asked += "like $it" },
                onAddImages = {},
                onLoadImage = { _, _ -> null },
                onLoadRecordedTrack = {
                    recordedTracks++
                    recorded
                },
            )
        }

    /** Where everything that says something on the page stands. */
    private fun bounds(): Map<String, List<Rect>> =
        compose
            .onAllNodes(hasAnyAncestor(hasTestTag("activity-detail-list")), useUnmergedTree = true)
            .fetchSemanticsNodes()
            .mapNotNull { node ->
                val said =
                    node.config.getOrNull(SemanticsProperties.Text)?.joinToString()
                        ?: node.config.getOrNull(SemanticsProperties.ContentDescription)?.joinToString()
                said?.let { it to node.boundsInRoot }
            }.groupBy({ it.first }, { it.second })

    private fun awaitMap(description: String) =
        compose.waitUntil(20_000) {
            compose.onAllNodes(hasContentDescription(description)).fetchSemanticsNodes().isNotEmpty()
        }

    private fun openMap(): MapView {
        awaitMap("Activity route map")
        compose.onNodeWithContentDescription("Activity route map").performClick()
        compose.waitForIdle()
        return dialogMaps().single()
    }

    private fun dialogMaps() =
        ShadowDialog
            .getLatestDialog()
            .window!!
            .decorView
            .descendants()
            .filterIsInstance<MapView>()

    private fun View.descendants(): Sequence<View> =
        sequence {
            yield(this@descendants)
            if (this@descendants is ViewGroup) for (at in 0 until childCount) yieldAll(getChildAt(at).descendants())
        }

    private fun MapView.points() =
        overlays
            .filterIsInstance<Polyline>()
            .single()
            .actualPoints.size

    private fun scrollTo(tag: String) =
        compose.onNodeWithTag("activity-detail-list").performScrollToNode(hasTestTag(tag))

    @Test
    fun `it says more is coming, and lets nothing be changed`() {
        show()
        compose.onNodeWithText("From the feed").assertIsDisplayed()
        compose.onNodeWithText("2.00 km").assertExists()
        compose.onNodeWithTag("activity-more-options").assertDoesNotExist()
        compose.onNodeWithText("Splits").assertDoesNotExist()
        compose.onNodeWithText("Best efforts").assertDoesNotExist()
        scrollTo("activity-detail-pending")
        compose.onNodeWithText("Try again").assertDoesNotExist()
    }

    @Test
    fun `it says why the rest is missing, and tries again`() {
        state = DetailUiState(feedCopy = card, errorMessage = ActionError("error_network", "refused"))
        show()
        scrollTo("activity-detail-pending")
        compose.onNodeWithText("Could not connect to the server.").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(1, refreshes)
        compose.onNodeWithText("From the feed").assertExists()
    }

    @Test
    fun `a strength workout without a route shows its figures while its sets are on the way`() {
        val strength = StrengthSummary(1_800, 7, reps = 35, volumeKg = 900.0, recordCount = 0, workoutId = "w")
        state = DetailUiState(feedCopy = card.copy(sport = "strength_training", strength = strength))
        show()
        compose.onNodeWithText("7").assertExists()
        scrollTo("activity-detail-pending")
    }

    @Test
    fun `the detail takes its place without moving what is read, and only it is edited`() {
        val story = List(120) { "word" }.joinToString(" ")
        state = DetailUiState(feedCopy = card.copy(description = story))
        show()
        scrollTo("activity-detail-pending")
        val before = compose.onNodeWithText(story).fetchSemanticsNode().positionInRoot
        state = DetailUiState(activity = detail.copy(description = story))
        compose.waitForIdle()
        compose.onNodeWithTag("activity-detail-pending").assertDoesNotExist()
        assertEquals(before, compose.onNodeWithText(story).fetchSemanticsNode().positionInRoot)
        compose.onNodeWithText("Splits").assertExists()

        compose.onNodeWithTag("activity-detail-list").performScrollToIndex(0)
        compose.onNodeWithText("From the server").assertExists()
        compose.onNodeWithTag("activity-more-options").performClick()
        compose.onNodeWithTag("activity-edit").performClick()
        compose.onNodeWithTag("activity-detail-list").performScrollToNode(hasTestTag("activity-editor"))
        compose.onNodeWithText("Save").performScrollTo().performClick()
        assertEquals(
            listOf(ActivityUpdate("From the server", story, false, "run", listOf("workout"))),
            updates,
        )
    }

    @Test
    @Config(qualifiers = "w400dp-h2400dp")
    fun `nothing on the page moves when the detail takes the copy's place`() {
        val lifts = StrengthSummary(1_800, 7, 35, 900.0, 0, exercises = listOf(lift("Squat"), lift("Deadlift")))
        val pages =
            mapOf(
                "a route with photos" to card.copy(track = simplified, images = photos),
                "a route without photos" to card.copy(track = simplified),
                "someone else's" to
                    card.copy(track = simplified, userId = "b", athlete = SocialUser("b", "Bea", "Berg", "avatar")),
                "photos without a route" to card.copy(images = photos),
                "a strength workout" to card.copy(sport = "strength_training", strength = lifts),
                "a strength workout with logged sets" to
                    card.copy(
                        sport = "strength_training",
                        strength = lifts.copy(workoutId = "w"),
                        location = Coordinates(59.0, 18.0),
                    ),
                "added by hand" to card.copy(name = null, description = null, tags = emptyList(), metrics = null),
            )
        state = DetailUiState(feedCopy = card.copy(id = "none"))
        show()
        for ((what, copy) in pages) {
            val page = copy.copy(id = what)
            state = DetailUiState(feedCopy = page, ownId = "a")
            compose.waitForIdle()
            if (page.track != null) awaitMap("Activity route map")
            if (page.location != null) awaitMap("Map of where the activity was done")
            val before = bounds()
            assertTrue("$what shows only $before", before.size > 8)
            state =
                DetailUiState(
                    activity =
                        page.withoutDetail().copy(
                            track = page.track?.let { recorded },
                            analysis = detail.analysis,
                            matchedRouteCount = 3,
                        ),
                    ownId = "a",
                )
            compose.waitForIdle()
            val after = bounds()
            // The splits have a "Pace" of their own.
            val moved = before.filter { (said, places) -> after[said]?.containsAll(places) != true }
            assertEquals("$what moved to ${after.filterKeys { it in moved }}", emptyMap<String, List<Rect>>(), moved)
            assertTrue(what, "Splits" in after)
            assertEquals(what, page.userId == null, "More options" in after)
        }
    }

    @Test
    fun `going back, liking and the discussion work before the detail is there`() {
        show()
        compose.onNodeWithContentDescription("Back").performClick()
        scrollTo("activity-detail-pending")
        compose.onNodeWithContentDescription("Like activity").performClick()
        compose.onNodeWithContentDescription("1 comments").performClick()
        assertEquals(listOf("back", "like true", "discussion of a"), asked)
    }

    @Test
    fun `an open photo stays open when the detail comes, and only then can its owner delete it`() {
        state = DetailUiState(feedCopy = card.copy(images = photos, userId = "me"), ownId = "me")
        show()
        compose.onNodeWithTag("activity-photo-strip").performScrollTo()
        compose.onNodeWithContentDescription("Photo 2 of 2").performClick()
        compose.onNodeWithContentDescription("Close photos").assertIsDisplayed()
        compose.onNodeWithContentDescription("Delete photo").assertDoesNotExist()

        state = DetailUiState(activity = detail.copy(images = photos, userId = "me"), ownId = "me")
        compose.waitForIdle()
        // The photo in the strip and the one in the viewer.
        compose.onAllNodesWithContentDescription("Photo 2 of 2").assertCountEquals(2)
        compose.onNodeWithContentDescription("Delete photo").assertIsDisplayed()

        state = DetailUiState(activity = detail.copy(images = photos, userId = "other"), ownId = "me")
        compose.onNodeWithContentDescription("Delete photo").assertDoesNotExist()
    }

    @Test
    fun `an open map stays where it was moved when the detail comes, and only then gets every point`() {
        state = DetailUiState(feedCopy = card.copy(track = simplified))
        show()
        val map = openMap()
        compose.runOnUiThread { map.controller.setZoom(15.0) }
        compose.waitForIdle()
        assertEquals(2, map.points())
        assertEquals(0, recordedTracks)

        state = DetailUiState(activity = detail.copy(track = simplified))
        compose.waitForIdle()
        assertEquals(1, recordedTracks)
        assertEquals(map, dialogMaps().single())
        assertEquals(101, map.points())
        assertEquals(15.0, map.zoomLevelDouble, 0.0)
    }

    @Test
    fun `an activity that turns out to be gone takes its open map with it`() {
        state = DetailUiState(feedCopy = card.copy(track = simplified))
        show()
        openMap()
        state = DetailUiState(errorMessage = ActionError("error_generic", "HTTP 404"))
        compose.waitForIdle()
        assertFalse(ShadowDialog.getLatestDialog().isShowing)
        compose.onNodeWithTag("activity-detail-list").assertDoesNotExist()
        compose.onNodeWithText("From the feed").assertDoesNotExist()
        compose.onNodeWithText("HTTP 404", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(1, refreshes)
    }

    @Test
    fun `turning the phone keeps the place on the page`() {
        val page = StateRestorationTester(compose)
        page.setContent { Page() }
        scrollTo("activity-detail-pending")
        val before = bounds()
        page.emulateSavedInstanceStateRestore()
        assertEquals(before, bounds())
        state = DetailUiState(activity = detail.copy(description = card.description))
        compose.waitForIdle()
        compose.onNodeWithText("Short").assertIsDisplayed()
    }
}
