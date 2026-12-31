package app.kondis.strength

import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.room.Room
import androidx.room.withTransaction
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import app.kondis.model.UnitSystem
import app.kondis.ui.theme.KondisTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** When a phone loads the exercises, routines and past workouts. Its view model lives as long as the app, as there. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class StrengthCatalogTest {
    @get:Rule
    val compose = createComposeRule()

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
    private val background = CoroutineScope(Dispatchers.IO)
    private val app =
        object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
    private var open by mutableStateOf(false)
    private lateinit var strength: StrengthViewModel

    /** Everything the app showed, in order. */
    private val shown = mutableListOf<StrengthSnapshot>()

    /** The server's state. */
    @Volatile
    private var exercises = listOf("Bench press")

    @Volatile
    private var routines = listOf("Push")

    @Volatile
    private var past = listOf("Monday")

    @Volatile
    private var active: StrengthDocument? = null

    /** The phone has no network. */
    @Volatile
    private var offline = false

    /** Holds the answer with the exercises back, while there is one. */
    @Volatile
    private var hold: CountDownLatch? = null

    init {
        server.api = { method, path ->
            when {
                offline -> {
                    null
                }

                path == "/api/v1/strength/exercises" -> {
                    hold?.await(20, TimeUnit.SECONDS)
                    exercises.joinToString(",", "[", "]") { exercise(it) }
                }

                path == "/api/v1/strength/routines" -> {
                    routines.joinToString(",", "[", "]") { """{"id":"$it","name":"$it","plan":{}}""" }
                }

                path == "/api/v1/strength/workouts" -> {
                    past.joinToString(",", """{"workouts":[""", "]}") { workout(it) }
                }

                path == "/api/v1/strength/workouts/active" -> {
                    val document = active?.let { strengthJson.encodeToString(StrengthDocument.serializer(), it) }
                    """{"active":$document}"""
                }

                path == "/api/v1/strength/workouts/own/finish" -> {
                    val finished = checkNotNull(active).workout.copy(status = "finished")
                    active = null
                    past = listOf(finished.name) + past
                    val document = StrengthDocument(finished.copy(id = finished.name), StrengthContext())
                    strengthJson.encodeToString(StrengthDocument.serializer(), document)
                }

                else -> {
                    error("$method $path")
                }
            }
        }
    }

    @After
    fun tearDown() {
        background.cancel()
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun workout(name: String) = """{"id":"$name","name":"$name","startedAt":"2026-12-20T10:00:00Z"}"""

    private fun exercise(name: String) =
        """{"id":"$name","name":"$name","equipment":"barbell","measure":"weight_reps"}"""

    private fun activeWorkout() =
        StrengthDocument(StrengthWorkout("own", "Legs", "active", "2026-12-20T10:00:00Z"), StrengthContext())

    /** Runs [block] on another thread: the main thread must stay free for what it waits for. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun <T> run(block: suspend () -> T): T {
        val result = background.async { block() }
        server.await("the background work") { result.isCompleted }
        return result.getCompleted()
    }

    /** Starts the app, on another screen than strength training. */
    private fun startApp() {
        strength =
            StrengthViewModel(repository, server.settings, server.events).also { viewModels.put("strength", it) }
        app.lifecycle.currentState = Lifecycle.State.RESUMED
        val _ = background.launch(Dispatchers.Main) { strength.snapshot.collect(shown::add) }
        compose.setContent {
            KondisTheme {
                CompositionLocalProvider(LocalLifecycleOwner provides app) {
                    if (open) StrengthRoute(UnitSystem.Metric, {}, {}, strength)
                }
            }
        }
        server.await("the connection") { server.down || server.sockets.isNotEmpty() }
        settle()
    }

    private fun settle() {
        compose.waitForIdle()
        server.settle()
        compose.waitForIdle()
    }

    /** Opens or leaves the strength screen. */
    private fun visit(visible: Boolean = true) {
        compose.runOnIdle { open = visible }
        compose.waitForIdle()
    }

    /** Puts the app in the background, or back on the screen. */
    private fun show(visible: Boolean) {
        server.show(visible)
        compose.runOnIdle {
            app.lifecycle.currentState = if (visible) Lifecycle.State.RESUMED else Lifecycle.State.CREATED
        }
        compose.waitForIdle()
    }

    private val catalog get() = strength.snapshot.value.catalog
    private val lists get() =
        Triple(catalog.exercises.map { it.name }, catalog.routines.map { it.name }, catalog.history.map { it.name })

    /** How often each part of the catalog was asked for. */
    private val loads get() =
        listOf("exercises", "routines", "workouts").map { server.count("GET /api/v1/strength/$it") }

    private val once = listOf(1, 1, 1)

    private fun assertShown(text: String) = compose.onNodeWithText(text, substring = true).assertExists()

    @Test
    fun `lists that could not be loaded at the start load once when the network is back`() {
        offline = true
        server.down = true
        startApp()
        assertEquals(Triple(emptyList<String>(), emptyList<String>(), emptyList<String>()), lists)

        server.requests.clear()
        offline = false
        server.down = false
        server.await("the lists") { catalog.exercises.isNotEmpty() }
        settle()
        assertEquals(Triple(exercises, routines, past), lists)
        assertEquals(once, loads)
    }

    @Test
    fun `lists asked for before the network came back load again when that fails`() {
        startApp()
        routines = listOf("Pull")
        val answers = server.api
        val slow = CountDownLatch(1)
        server.api = { method, path ->
            if (path.endsWith("/exercises")) {
                slow.await(20, TimeUnit.SECONDS)
                null
            } else {
                answers(method, path)
            }
        }
        server.requests.clear()
        visit()
        server.await("the load") { loads == once }
        server.api = answers
        server.sockets.single().close(1001, "Restarting")
        server.await("the connection") { server.count(ACTIVE) == 1 }
        settle()
        assertEquals(once, loads)

        slow.countDown()
        server.await("the routine") { catalog.routines.map { it.name } == listOf("Pull") }
        settle()
        assertEquals(listOf(2, 2, 2), loads)
    }

    @Test
    fun `a routine made on the web shows on the next visit`() {
        startApp()
        visit()
        settle()
        assertShown("Push")
        visit(false)

        routines = listOf("Push", "Pull")
        server.requests.clear()
        visit()
        server.await("the routine") { catalog.routines.size == 2 }
        settle()
        assertShown("Pull")
        assertEquals(once, loads)
    }

    @Test
    fun `the lists stay on screen while they load again and when that fails`() {
        startApp()
        routines = listOf("Pull")
        val slow = CountDownLatch(1)
        hold = slow
        server.requests.clear()
        visit()
        server.await("the load") { loads == once }
        compose.waitForIdle()
        assertShown("Push")
        assertShown("Monday")

        offline = true
        visit(false)
        hold = null
        slow.countDown()
        server.await("the routine") { catalog.routines.map { it.name } == listOf("Pull") }
        server.requests.clear()
        visit()
        server.await("the load") { server.requests.isNotEmpty() }
        settle()
        assertShown("Pull")
        assertShown("Monday")
    }

    @Test
    fun `the last workout is the one finished on another device while the screen is open`() {
        startApp()
        visit()
        settle()
        assertShown("Monday")

        past = listOf("Tuesday", "Monday")
        server.requests.clear()
        server.send(finished("Tuesday"))
        server.await("the workout") { catalog.history.size == 2 }
        settle()
        assertShown("Tuesday")
        assertEquals(once, loads)

        // An event about a workout that is here already.
        server.requests.clear()
        server.send(finished("Tuesday"))
        settle()
        assertEquals(emptyList<String>(), server.requests.toList())
    }

    @Test
    fun `the app's return, the open screen and the connection load the lists once`() {
        startApp()
        visit()
        settle()
        show(false)
        server.await("the connection to close") { server.sockets.isEmpty() }
        past = listOf("Tuesday", "Monday")
        server.requests.clear()

        show(true)
        server.await("the connection") { server.sockets.isNotEmpty() }
        server.await("the workout") { catalog.history.size == 2 }
        settle()
        assertEquals(once, loads)
    }

    @Test
    fun `an app that starts on the strength screen loads the lists once`() {
        open = true
        startApp()
        server.await("the lists") { catalog.exercises.isNotEmpty() }
        settle()
        assertEquals(once, loads)
    }

    @Test
    fun `another account gets its own lists and never sees the last one's`() {
        active = activeWorkout()
        startApp()
        server.await("the workout") { strength.snapshot.value.document != null }
        val first = server.accountKey

        exercises = listOf("Squat")
        routines = emptyList()
        past = emptyList()
        active = null
        // The database stays busy for longer than the test waits, so the next account's own lists take a while.
        val busy = CountDownLatch(1)
        val locked = CountDownLatch(1)
        val _ =
            background.launch {
                database.withTransaction {
                    locked.countDown()
                    busy.await(40, TimeUnit.SECONDS)
                }
            }
        server.await("the lock") { locked.count == 0L }
        run { server.settings.setSession(server.token, "user-2", "user") }
        server.await("the first account's to go") { strength.snapshot.value == StrengthSnapshot() }
        shown.clear()
        busy.countDown()
        server.await("the exercises") { catalog.exercises.map { it.name } == listOf("Squat") }
        settle()
        assertEquals(Triple(listOf("Squat"), emptyList<String>(), emptyList<String>()), lists)
        assertTrue(shown.none { it.document != null || it.catalog.history.isNotEmpty() })

        // The first account keeps what it had.
        val kept = checkNotNull(run { database.strengthDao().get(first) })
        assertTrue("Bench press" in kept.catalog && kept.document != null)
    }

    @Test
    fun `a load for the last account does not reach the next one`() {
        startApp()
        val slow = CountDownLatch(1)
        hold = slow
        server.requests.clear()
        visit()
        server.await("the load") { loads == once }
        hold = null
        exercises = listOf("Squat")
        run { server.settings.setSession(server.token, "user-2", "user") }
        server.await("the next account's exercises") { catalog.exercises.map { it.name } == listOf("Squat") }
        exercises = listOf("Bench press")
        slow.countDown()
        settle()
        assertEquals(listOf("Squat"), catalog.exercises.map { it.name })
    }

    @Test
    fun `an open workout and its unsent edits stay as they are`() {
        active = activeWorkout()
        startApp()
        server.await("the workout") { strength.snapshot.value.document != null }
        val edit = PendingStrengthOp(server.accountKey, "own", "op", 1, """{"type":"noop"}""")
        run {
            database.strengthDao().enqueue(listOf(edit))
            val cache = checkNotNull(database.strengthDao().get(server.accountKey))
            val edited = activeWorkout().let { it.copy(workout = it.workout.copy(name = "Edited here")) }
            val document = strengthJson.encodeToString(StrengthDocument.serializer(), edited)
            database.strengthDao().save(cache.copy(document = document))
        }

        routines = listOf("Pull")
        visit()
        server.await("the routine") { catalog.routines.map { it.name } == listOf("Pull") }
        assertEquals(
            "Edited here",
            strength.snapshot.value.document
                ?.workout
                ?.name,
        )
        assertEquals(listOf(edit), run { database.strengthDao().pending(server.accountKey, "own") })
    }

    @Test
    fun `a workout finished while the lists load stays the last one`() {
        active = activeWorkout()
        startApp()
        server.await("the workout") { strength.snapshot.value.document != null }
        val slow = CountDownLatch(1)
        hold = slow
        routines = listOf("Pull")
        server.requests.clear()
        visit()
        server.await("the load") { loads == once }

        run { repository.finish("own", FinishStrength("2026-12-20T11:00:00Z", "Legs", null, null)) }
        server.await("the finished workout") { lists.third == listOf("Legs", "Monday") }
        hold = null
        slow.countDown()
        server.await("the lists") { catalog.routines.map { it.name } == listOf("Pull") }
        settle()
        assertEquals(listOf("Legs", "Monday"), lists.third)
    }

    private fun finished(id: String) =
        """{"type":"strength-workout.updated","userId":"u","workout":{"id":"$id","status":"finished","revision":3}}"""

    private companion object {
        const val ACTIVE = "GET /api/v1/strength/workouts/active"
    }
}
