package app.kondis.strength

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.core.content.edit
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import app.kondis.ui.feed.FeedViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration

/** What a phone asks its server for while a workout is logged, with the feed open behind it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class StrengthRealtimeTest {
    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val repository =
        StrengthRepository(
            database,
            server.apiFactory,
            server.settings,
            StrengthNotifications(server.context),
            DeviceLocation(server.context),
            server.context,
        )
    private val viewModels = ViewModelStore()
    private val screen = CoroutineScope(Dispatchers.Main)
    private lateinit var feed: FeedViewModel
    private lateinit var workout: StrengthViewModel

    /** The server's state. */
    @Volatile
    private var revision = 1

    @Volatile
    private var active = true

    /** The live workouts the server lists. */
    @Volatile
    private var listed = listOf("live-own", "live-friend")

    init {
        server.api = { method, path ->
            when (path) {
                "/api/v1/feed" -> {
                    """{"activities":[],"nextCursor":null,"total":0}"""
                }

                "/api/v1/live-activities" -> {
                    listed.joinToString(",", "[", "]") { id ->
                        """{"id":"$id","startedAt":"$START","status":"recording","strength":${progress(id, 0)}}"""
                    }
                }

                "/api/v1/strength/workouts/active" -> {
                    if (active) """{"active":${document()}}""" else """{"active":null}"""
                }

                "/api/v1/strength/workouts/own" -> {
                    document()
                }

                "/api/v1/strength/workouts/own/ops" -> {
                    revision++
                    // As the real server: the events go out before the answer.
                    announce(revision - 1)
                    Thread.sleep(150)
                    """{"revision":$revision,"applied":["op"]}"""
                }

                "/api/v1/strength/workouts" -> {
                    """{"workouts":[]}"""
                }

                "/api/v1/strength/exercises", "/api/v1/strength/routines" -> {
                    "[]"
                }

                else -> {
                    error("$method $path")
                }
            }
        }
    }

    @After
    fun tearDown() {
        screen.cancel()
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun document(): String =
        strengthJson.encodeToString(
            StrengthDocument.serializer(),
            StrengthDocument(StrengthWorkout("own", "Legs", "active", START, revision = revision), StrengthContext()),
        )

    private fun progress(
        id: String,
        sets: Int,
    ) = """{"workoutId":"${id.removePrefix("live-")}","workoutName":"Legs","setsDone":$sets,"setsPlanned":25}"""

    private fun live(
        id: String,
        status: String,
        sets: Int,
    ) = server.send(
        """{"type":"live-strength.updated","userId":"u","live":{"id":"$id","status":"$status",""" +
            """"startedAt":"$START","activityId":null,"progress":${progress(id, sets)}}}""",
    )

    private fun changed(status: String) =
        server.send(
            """{"type":"strength-workout.updated","userId":"u",""" +
                """"workout":{"id":"own","status":"$status","revision":$revision}}""",
        )

    private fun announce(sets: Int) {
        changed("active")
        live("live-own", "recording", sets)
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
        feed = FeedViewModel(activities, repository, server.events)
        workout = StrengthViewModel(repository, server.settings, server.events)
        viewModels.put("feed", feed)
        viewModels.put("workout", workout)
        screen.launch { feed.state.collect {} }
        server.await("the workout") { revisionShown() == 1 && setsShown("live-own") == 0 }
        server.settle()
        server.requests.clear()
    }

    private fun revisionShown() =
        runBlocking { database.strengthDao().get(server.accountKey) }
            ?.document
            ?.let { strengthJson.decodeFromString<StrengthDocument>(it).workout.revision }

    /** The sets done on the feed's card of the live workout [id], or null when it shows none. */
    private fun setsShown(id: String): Int? =
        feed.state.value.liveStrength
            .find { it.id == id }
            ?.strength
            ?.setsDone

    private fun edit(number: Int) =
        runBlocking {
            val op = PendingStrengthOp(server.accountKey, "own", "op-$number", number.toLong(), """{"type":"noop"}""")
            database.strengthDao().enqueue(listOf(op))
        }

    /** One sync, as the worker runs it. */
    private fun sync() {
        val worker = Thread { runBlocking { repository.syncPending() } }.apply { start() }
        server.await("the sync") { !worker.isAlive }
    }

    @Test
    fun `a set checked off here is sent and read back once`() {
        open()
        edit(1)
        sync()
        server.settle()
        assertEquals(
            listOf("POST /api/v1/strength/workouts/own/ops", "GET /api/v1/strength/workouts/own"),
            server.requests.toList(),
        )
        assertEquals(2, revisionShown())
        assertEquals(1, setsShown("live-own"))
    }

    @Test
    fun `syncs left over from edits made offline ask for nothing`() {
        open()
        repeat(5) { edit(it) }
        repeat(5) { sync() }
        server.settle()
        assertEquals(
            listOf("POST /api/v1/strength/workouts/own/ops", "GET /api/v1/strength/workouts/own"),
            server.requests.toList(),
        )
    }

    @Test
    fun `an edit whose answer could not be read back is read by the next sync`() {
        open()
        edit(1)
        val api = server.api
        server.api = { method, path -> if (method == "GET") null else api(method, path) }
        val failed = runCatching { runBlocking { repository.syncPending() } }
        assertTrue(failed.isFailure)
        server.api = api
        server.requests.clear()
        runBlocking { repository.syncPending() }
        assertEquals(listOf("GET /api/v1/strength/workouts/own"), server.requests.toList())
        assertEquals(2, revisionShown())
    }

    @Test
    fun `an edit from another device is fetched, and an old event is not`() {
        open()
        changed("active")
        server.settle()
        assertEquals(emptyList<String>(), server.requests.toList())
        revision++
        changed("active")
        server.await("the edit") { revisionShown() == 2 }
        server.settle()
        assertEquals(listOf("GET /api/v1/strength/workouts/active"), server.requests.toList())
    }

    @Test
    fun `a workout finished elsewhere closes here and shows up in the feed`() {
        open()
        active = false
        changed("finished")
        live("live-own", "ended", 25)
        server.await("the workout to close") { revisionShown() == null && setsShown("live-own") == null }
        server.settle()
        assertEquals(
            setOf("GET /api/v1/strength/workouts/active", "GET /api/v1/feed"),
            server.requests.toSet(),
        )
        assertEquals(2, server.requests.size)
        assertEquals(0, setsShown("live-friend"))
    }

    @Test
    fun `followed workouts update from their events`() {
        open()
        repeat(5) { live("live-friend", "recording", it + 1) }
        server.await("the sets") { setsShown("live-friend") == 5 }
        live("live-own", "discarded", 0)
        server.await("the discarded workout to go") { setsShown("live-own") == null }
        server.settle()
        assertEquals(emptyList<String>(), server.requests.toList())
        // One the feed does not know: the event does not say whose it is, so it is fetched.
        listed = listOf("live-friend", "live-new")
        live("live-new", "recording", 1)
        server.await("the new workout") { setsShown("live-new") != null }
        server.settle()
        assertEquals(listOf("GET /api/v1/live-activities"), server.requests.toList())
    }

    @Test
    fun `a workout that ended while the connection was lost is fetched into the feed`() {
        open()
        listed = listOf("live-own")
        server.sockets.single().close(1001, "Restarting")
        server.await("the workout to go") { setsShown("live-friend") == null }
        server.settle()
        assertEquals(1, server.count("GET /api/v1/live-activities"))
        assertEquals(1, server.count("GET /api/v1/feed"))
    }

    @Test
    fun `a workout that ended while the app was away loads the feed once`() {
        open()
        feed.setNearTop(true, "user-1")
        server.show(false)
        server.await("the connection to close") { server.sockets.isEmpty() }
        ShadowSystemClock.advanceBy(Duration.ofHours(8))
        listed = listOf("live-own")
        server.show(true)
        feed.setNearTop(true, "user-1")
        server.await("the connection") { server.sockets.isNotEmpty() }
        server.settle()
        assertEquals(null, setsShown("live-friend"))
        assertEquals(1, server.count("GET /api/v1/feed"))
    }

    @Test
    fun `coming back to another screen than the feed does not load it`() {
        open()
        feed.setNearTop(true, "user-1")
        feed.setNearTop(false, "user-1")
        server.show(false)
        server.await("the connection to close") { server.sockets.isEmpty() }
        ShadowSystemClock.advanceBy(Duration.ofHours(8))
        server.show(true)
        server.await("the connection") { server.count("GET /api/v1/live-activities") == 1 }
        server.settle()
        assertEquals(0, server.count("GET /api/v1/feed"))
    }

    @Test
    fun `a feed that could not be loaded on return is loaded once the connection is back`() {
        open()
        feed.setNearTop(true, "user-1")
        server.show(false)
        server.await("the connection to close") { server.sockets.isEmpty() }
        ShadowSystemClock.advanceBy(Duration.ofHours(8))
        val api = server.api
        server.api = { method, path -> if (path == "/api/v1/feed") null else api(method, path) }
        feed.setNearTop(true, "user-1")
        server.await("the failure") { server.count("GET /api/v1/feed") == 1 }
        server.settle()
        server.api = api
        server.show(true)
        server.await("the feed") { server.count("GET /api/v1/feed") == 2 }
        server.settle()
        assertEquals(2, server.count("GET /api/v1/feed"))
        assertEquals(null, feed.state.value.errorMessage)
    }

    private fun remindersAfterIdleAlarm(): Int {
        shadowOf(server.context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        // As if the workout had not changed for an hour.
        server.context
            .getSharedPreferences("strength_idle", Context.MODE_PRIVATE)
            .edit(commit = true) { putLong("since", System.currentTimeMillis() - 3_600_000) }
        runBlocking { repository.handleIdleCheck("own") }
        return shadowOf(server.context.getSystemService(NotificationManager::class.java))
            .allNotifications
            .count { it.extras.getString(Notification.EXTRA_TITLE) == "Are you still working out?" }
    }

    @Test
    fun `the idle reminder is dropped for a workout finished elsewhere`() {
        open()
        active = false
        assertEquals(0, remindersAfterIdleAlarm())
        assertEquals(null, revisionShown())
    }

    @Test
    fun `the idle reminder comes for a workout still active`() {
        open()
        assertEquals(1, remindersAfterIdleAlarm())
    }

    @Test
    fun `the idle reminder comes when the server does not answer`() {
        open()
        server.api = { _, _ -> null }
        assertEquals(1, remindersAfterIdleAlarm())
    }

    private companion object {
        const val START = "2026-12-20T10:00:00Z"
    }
}
