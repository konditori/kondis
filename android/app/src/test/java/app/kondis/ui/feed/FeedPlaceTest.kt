package app.kondis.ui.feed

import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.Dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.local.KondisDatabase
import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.data.testActivity
import app.kondis.location.DeviceLocation
import app.kondis.model.ActivityPage
import app.kondis.model.UnitSystem
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import app.kondis.ui.theme.KondisTheme
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** The feed when there is a new activity in it while somebody reads further down. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-xxhdpi", application = Application::class)
class FeedPlaceTest {
    @get:Rule
    val compose = createComposeRule()

    /** Everything there will be. At first the server does not have the newest one yet. */
    private val all = List(300) { testActivity(it) }

    @Volatile
    private var activities = all.drop(1)

    /** The live workouts the server lists. */
    @Volatile
    private var live = listOf("friend")

    /** Runs once an answer with the feed is made and before it is sent. */
    @Volatile
    private var beforeSending: () -> Unit = {}
    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val viewModels = ViewModelStore()
    private val screen =
        object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
    private var onScreen by mutableStateOf(true)
    private lateinit var feed: FeedViewModel
    private val state get() = feed.state.value
    private val shown get() = state.activities.map { it.id }
    private val pages get() = server.count("GET /api/v1/feed")

    init {
        server.answers = { request ->
            when (request.url.encodedPath) {
                "/api/v1/feed" -> {
                    val from = request.url.queryParameter("cursor")?.toInt() ?: 0
                    val next = (from + 20).takeIf { it < activities.size }?.toString()
                    val page = ActivityPage(activities.drop(from).take(20), next, activities.size)
                    server.json.encodeToString(ActivityPage.serializer(), page).also { beforeSending() }
                }

                "/api/v1/live-activities" -> {
                    live.joinToString(",", "[", "]") {
                        """{"id":"$it","startedAt":"$START","status":"recording","strength":$PROGRESS}"""
                    }
                }

                else -> {
                    null
                }
            }
        }
    }

    @After
    fun tearDown() {
        compose.runOnIdle { viewModels.clear() }
        server.close()
        database.close()
    }

    private fun open() {
        val activities =
            ActivityRepository(
                server.context,
                database.activityDao(),
                server.apiFactory,
                server.settings,
                server.json,
                ImageLoader(server.context, server.apiFactory, server.settings),
            )
        val strength =
            StrengthRepository(
                database,
                server.apiFactory,
                server.settings,
                StrengthNotifications(server.context),
                DeviceLocation(server.context),
                server.context,
            )
        screen.lifecycle.currentState = Lifecycle.State.RESUMED
        feed = FeedViewModel(activities, strength, server.events)
        viewModels.put("feed", feed)
        compose.setContent {
            // As the app does it: the feed's place outlives a screen on top of it.
            val places = rememberSaveableStateHolder()
            CompositionLocalProvider(LocalLifecycleOwner provides screen) {
                KondisTheme {
                    if (onScreen) {
                        places.SaveableStateProvider("feed") {
                            FeedRoute(UnitSystem.Metric, "user-1", {}, {}, viewModel = feed)
                        }
                    }
                }
            }
        }
        await { state.activities.size >= 20 && state.liveStrength.isNotEmpty() && !state.refreshing }
        rest()
    }

    private fun await(condition: () -> Boolean) = compose.waitUntil(20_000) { compose.runOnIdle(condition) }

    /** Lets everything the feed starts by itself happen. */
    private fun rest() {
        val until = System.nanoTime() + 500_000_000
        while (System.nanoTime() < until) {
            compose.mainClock.advanceTimeBy(50)
            compose.waitForIdle()
            Thread.sleep(5)
        }
    }

    private fun scrollTo(row: Int) = compose.onNodeWithTag("activities-list").performScrollToIndex(row)

    /** Where in the list the card of the [index]th activity is, or null when it is out of sight. */
    private fun top(index: Int): Dp? {
        val tag = "activity-card-${all[index].id}"
        if (compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isEmpty()) return null
        val list = compose.onNodeWithTag("activities-list").getBoundsInRoot()
        return compose.onNodeWithTag(tag).getBoundsInRoot().top - list.top
    }

    private fun loadCards(count: Int) {
        while (state.activities.size < count) {
            val before = state.activities.size
            scrollTo(before - 1)
            await { state.activities.size > before && !state.loadingMore }
        }
        rest()
    }

    private fun friendFinishes() {
        activities = all
        live = emptyList()
        server.send(
            """{"type":"live-strength.updated","userId":"u","live":{"id":"friend","status":"ended",""" +
                """"startedAt":"$START","activityId":null,"progress":$PROGRESS}}""",
        )
        await { state.liveStrength.isEmpty() }
        rest()
    }

    private fun friendFinishesWhileOffline() {
        activities = all
        live = emptyList()
        server.sockets.single().close(1001, "Restarting")
        await { state.liveStrength.isEmpty() }
        rest()
    }

    private fun recordingIsSent() {
        val dao = database.activityDao()
        val workout = QueuedWorkoutEntity(server.accountKey, "local-1", "run.gpx", "Run", START)
        runBlocking { dao.upsertQueuedWorkout(workout) }
        await { state.queuedWorkouts.isNotEmpty() }
        activities = all
        runBlocking { dao.deleteQueuedWorkout(server.accountKey, "local-1") }
        await { state.showSyncComplete }
        rest()
    }

    /** Reads far down while [event] happens, and then goes back to the start of the feed. */
    private fun keepsPlace(event: () -> Unit) {
        open()
        loadCards(60)
        scrollTo(45)
        rest()
        val before = shown
        val asked = pages
        val place = top(45)
        assertNotNull(place)
        event()
        assertEquals(before, shown)
        assertEquals(place, top(45))
        assertEquals(asked, pages)

        scrollTo(0)
        await { shown.first() == all[0].id }
        rest()
        assertEquals(asked + 1, pages)
    }

    @Test
    fun `a live workout that ends leaves a reader far down alone`() = keepsPlace(::friendFinishes)

    @Test
    fun `one that ended while the connection was lost does, too`() = keepsPlace(::friendFinishesWhileOffline)

    @Test
    fun `a recording that is sent does, too`() = keepsPlace(::recordingIsSent)

    @Test
    fun `a reader who has opened a card far down comes back to it`() {
        open()
        loadCards(60)
        scrollTo(45)
        rest()
        val before = shown
        val asked = pages
        compose.runOnIdle { onScreen = false }
        friendFinishes()
        compose.runOnIdle { onScreen = true }
        rest()
        assertEquals(before, shown)
        assertNotNull(top(46))
        assertEquals(asked, pages)
    }

    @Test
    fun `at the start of the feed the new activity shows at once`() {
        open()
        val asked = pages
        friendFinishes()
        assertEquals(all[0].id, shown.first())
        assertEquals(asked + 1, pages)
    }

    @Test
    fun `a feed left at its start is loaded while another screen covers it`() {
        open()
        val asked = pages
        compose.runOnIdle { onScreen = false }
        recordingIsSent()
        assertEquals(asked + 1, pages)
    }

    @Test
    fun `an activity that comes while the feed is being loaded is not missed`() {
        open()
        loadCards(60)
        scrollTo(0)
        rest()
        val asked = pages
        val gate = CountDownLatch(1)
        beforeSending = { gate.await(20, TimeUnit.SECONDS) }
        compose.runOnIdle { feed.refresh() }
        await { pages == asked + 1 }
        scrollTo(45)
        friendFinishes()
        gate.countDown()
        await { shown.first() == all[0].id }
    }

    private companion object {
        const val START = "2026-12-23T11:00:00Z"
        const val PROGRESS = """{"workoutId":"w","workoutName":"Legs","setsDone":1,"setsPlanned":25}"""
    }
}
