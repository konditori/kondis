package app.kondis.ui.detail

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import app.kondis.model.Activity
import app.kondis.model.ActivityAnalysis
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityMetrics
import app.kondis.model.ActivityPage
import app.kondis.model.ActivitySplit
import app.kondis.model.ActivityUpdate
import app.kondis.model.LikeState
import app.kondis.model.UnitSystem
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import app.kondis.strength.StrengthSummary
import app.kondis.takeout.TakeoutDocuments
import app.kondis.ui.theme.KondisTheme
import app.kondis.video.ActivityVideoUploads
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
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

private fun split(start: Double) = ActivitySplit(1_000.0, 300.0, start, start + 300, null, null)

/** What an activity that was never opened shows while its server is still answering. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityFeedCopyTest {
    private val server = RealtimeTestServer()
    private val database =
        Room
            .inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java)
            .setQueryCallback({ sql, _ -> if (sql.startsWith("SELECT * FROM activities ")) holdQuery() }, Runnable::run)
            .build()

    /** Set to hold the next query for the feed's copy, until [queryMayGoOn]. */
    @Volatile
    private var queryHeld: CountDownLatch? = null
    private val queryMayGoOn = CountDownLatch(1)
    private val viewModels = ViewModelStore()
    private val answerMaySend = CountDownLatch(1)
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
                    server.json.encodeToString(ActivityPage.serializer(), ActivityPage(listOf(card), null, 1))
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

    private fun open(): ActivityDetailViewModel {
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
            activity.load("a")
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
    private val updates = mutableListOf<ActivityUpdate>()

    private fun show() =
        compose.setContent {
            KondisTheme(darkTheme = false) {
                ActivityDetailScreen(
                    state = state,
                    units = UnitSystem.Metric,
                    onBack = {},
                    onMatchedRoutes = {},
                    onBestEfforts = { _, _ -> },
                    onDiscussion = {},
                    onDeleted = {},
                    onUpdate = { update, _ -> updates += update },
                    onDelete = {},
                    onRefresh = { refreshes++ },
                    onLike = {},
                    onAddImages = {},
                    onLoadImage = { _, _ -> null },
                )
            }
        }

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
        state = DetailUiState(feedCopy = card, errorMessage = "Can't reach your Kondis server")
        show()
        scrollTo("activity-detail-pending")
        compose.onNodeWithText("Can't reach your Kondis server").assertIsDisplayed()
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
}
