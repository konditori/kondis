package app.kondis.ui.detail

import android.app.Application
import android.net.Uri
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasProgressBarRangeInfo
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import app.kondis.model.Activity
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityUpdate
import app.kondis.model.BestEffortHistory
import app.kondis.model.BestEffortHistoryEffort
import app.kondis.model.BestEffortOption
import app.kondis.model.MatchedRouteHistory
import app.kondis.model.UnitSystem
import app.kondis.strength.LiveStrengthRoute
import app.kondis.strength.LiveStrengthViewModel
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import app.kondis.strength.StrengthSummary
import app.kondis.takeout.TakeoutDocuments
import app.kondis.ui.components.ActionError
import app.kondis.ui.theme.KondisTheme
import app.kondis.video.ActivityVideoUploads
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** What shows when another page of the same kind opens. The pages share a view model, which lives as long as the app. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class PageSwitchTest {
    @get:Rule
    val compose = createComposeRule()

    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val activities =
        ActivityRepository(
            server.context,
            database.activityDao(),
            server.apiFactory,
            server.settings,
            server.json,
            ImageLoader(server.context, server.apiFactory, server.settings),
        )
    private val strength =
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

    /** The server's answers by path; it answers anything else with a 404. */
    private val answers = ConcurrentHashMap<String, String>()

    /** The paths whose answers it holds back. */
    private val held = ConcurrentHashMap<String, CountDownLatch>()

    init {
        server.api = { _, path ->
            val name = path.removePrefix("/api/v1/")
            val answer = answers[name]
            held[name]?.await(20, TimeUnit.SECONDS)
            answer
        }
    }

    @After
    fun tearDown() {
        held.values.forEach { it.countDown() }
        background.cancel()
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun <T : ViewModel> T.kept() = also { viewModels.put(it.javaClass.name, it) }

    private fun hold(path: String) = CountDownLatch(1).also { held[path] = it }

    /** Waits until the server has the request that it holds back. */
    private fun awaitRequest(path: String) =
        server.await("the request") { "/api/v1/$path" in server.requests.map { it.substringAfter(' ') } }

    /** Waits for [condition] while the screen runs too: it is the one that loads a live workout. */
    private fun awaitOnScreen(
        what: String,
        condition: () -> Boolean,
    ) = server.await(what) {
        compose.waitForIdle()
        condition()
    }

    /** Lets what [latch] holds back arrive. */
    private fun release(latch: CountDownLatch) {
        held.clear()
        latch.countDown()
        server.settle()
    }

    /** Runs what is ready on the main thread, and waits for no answer. */
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** Runs [block] on another thread: the main thread must stay free for what it waits for. */
    private fun run(block: suspend () -> Unit) {
        val work = background.async { block() }
        server.await("the background work") { work.isCompleted }
    }

    private fun signInAsAnother() = run { server.settings.setSession(server.token, "user-2", "user") }

    // Matched routes

    private fun matched(id: String) = "activities/$id/matched-routes"

    private fun answerMatched(
        id: String,
        vararg runs: String,
    ) {
        val history = MatchedRouteHistory(id, runs.map(::run))
        answers[matched(id)] = server.json.encodeToString(MatchedRouteHistory.serializer(), history)
    }

    private fun run(name: String) =
        Activity(
            id = name,
            sport = "run",
            name = name,
            description = null,
            excludeFromRankings = false,
            startedAt = "2026-12-20T10:00:00Z",
            timezoneOffsetMinutes = 60,
            metrics = null,
            createdAt = "2026-12-20T11:00:00Z",
            updatedAt = "2026-12-20T11:00:00Z",
        )

    private val routes by lazy { MatchedRoutesViewModel(activities).kept() }

    private fun runs() =
        routes.state.value.history
            ?.activities
            ?.map { it.name }

    @Test
    fun `matched routes that come late do not replace those of the activity opened since`() {
        answerMatched("a", "Lake")
        answerMatched("b", "Hill")
        val late = hold(matched("a"))
        routes.load("a")
        awaitRequest(matched("a"))
        routes.load("b")
        server.await("the routes") { runs() == listOf("Hill") }
        release(late)
        assertEquals(listOf("Hill"), runs())
    }

    @Test
    fun `matched routes of another activity go at once`() {
        answerMatched("a", "Lake")
        routes.load("a")
        server.await("the routes") { runs() == listOf("Lake") }
        routes.load("b")
        idle()
        assertNull(runs())
        server.await("the failure") { routes.state.value.errorMessage != null }
        assertNull(runs())
    }

    @Test
    fun `matched routes of the same activity load again, and stay meanwhile`() {
        answerMatched("a", "Lake")
        routes.load("a")
        server.await("the routes") { runs() == listOf("Lake") }

        answerMatched("a", "Lake", "Lake again")
        val late = hold(matched("a"))
        server.requests.clear()
        routes.load("a")
        awaitRequest(matched("a"))
        assertEquals(listOf("Lake"), runs())
        release(late)
        assertEquals(listOf("Lake", "Lake again"), runs())

        answers.clear()
        routes.load("a")
        server.await("the failure") { routes.state.value.errorMessage != null }
        assertEquals(listOf("Lake", "Lake again"), runs())
    }

    @Test
    fun `matched routes stay on screen while they load again and when that fails`() {
        val history = MatchedRouteHistory("a", listOf(run("Lake"), run("Hill")))
        var state by mutableStateOf(MatchedRoutesUiState(history = history, loading = true))
        compose.setContent { KondisTheme { MatchedRoutesScreen(state, UnitSystem.Metric, {}, {}) } }
        compose.onNodeWithText("2 activities", substring = true).assertExists()
        state = MatchedRoutesUiState(history = history, errorMessage = ActionError("error_network", "No connection"))
        compose.onNodeWithText("No connection", substring = true).assertExists()
        compose.onNodeWithText("2 activities", substring = true).assertExists()
    }

    @Test
    fun `another account does not see the last one's matched routes`() {
        answerMatched("a", "Lake")
        routes.load("a")
        server.await("the routes") { runs() == listOf("Lake") }
        signInAsAnother()
        val late = hold(matched("a"))
        server.requests.clear()
        routes.load("a")
        awaitRequest(matched("a"))
        assertNull(runs())
        release(late)
        assertEquals(listOf("Lake"), runs())
    }

    // Strength best efforts

    private fun exercise(name: String) =
        """{"id":"$name","name":"$name","equipment":"barbell","measure":"weight_reps"}"""

    private fun answerLifts(vararg names: String) {
        val best = """{"value":100,"weightKg":100,"reps":1,"workoutId":"w","achievedAt":"2026-12-20T10:00:00Z"}"""
        answers["strength/bests"] =
            names.joinToString(",", "[", "]") { """{"exercise":${exercise(it)},"heaviest":$best}""" }
        names.forEach { answers["strength/exercises/$it"] = """{"exercise":${exercise(it)}}""" }
    }

    private val lifts by lazy { StrengthBestsViewModel(strength).kept() }

    private fun lift() =
        lifts.state.value.detail
            ?.exercise
            ?.name

    private fun choices(): List<String> {
        val choices = lifts.state.value.lifts
        return choices.map { it.name }
    }

    @Test
    fun `a lift that comes late does not replace the one picked since`() {
        answerLifts("Bench", "Squat")
        val late = hold("strength/exercises/Bench")
        lifts.load("Bench")
        awaitRequest("strength/exercises/Bench")
        lifts.load("Squat")
        server.await("the lift") { lift() == "Squat" }
        release(late)
        assertEquals("Squat", lift())
    }

    @Test
    fun `another lift takes the last one away at once and leaves the choice`() {
        answerLifts("Bench", "Squat")
        var picked by mutableStateOf<String?>("Bench")
        compose.setContent { KondisTheme { StrengthBestsRoute(picked, UnitSystem.Metric, {}, {}, { _, _ -> }, lifts) } }
        server.await("the lift") { lift() == "Bench" }

        val late = hold("strength/exercises/Squat")
        compose.runOnIdle { picked = "Squat" }
        compose.waitForIdle()
        awaitRequest("strength/exercises/Squat")
        assertNull(lift())
        assertEquals(
            listOf("Bench", "Squat"),
            lifts.state.value.lifts
                .map { it.name },
        )
        compose.onNodeWithText("Squat").assertIsSelected()
        compose.onNode(LOADING).assertExists()

        release(late)
        assertEquals("Squat", lift())
        compose.waitForIdle()
        compose.onNodeWithText("Squat").assertIsSelected()
        compose.onNode(LOADING).assertDoesNotExist()
    }

    @Test
    fun `the same lift stays while it loads again and when that fails`() {
        answerLifts("Bench", "Squat")
        lifts.load(null)
        server.await("the lift") { lift() == "Bench" }
        val late = hold("strength/bests")
        server.requests.clear()
        lifts.load(null)
        awaitRequest("strength/bests")
        assertEquals("Bench", lift())
        answers.clear()
        release(late)
        server.await("the failure") { lifts.state.value.errorMessage != null }
        assertEquals("Bench", lift())
        assertEquals(2, lifts.state.value.lifts.size)

        // Only the list of lifts fails.
        answerLifts("Bench", "Squat")
        answers.remove("strength/bests")
        lifts.load("Bench")
        server.await("the lift") { !lifts.state.value.loading }
        assertNull(lifts.state.value.errorMessage)
        assertEquals(listOf("Bench", "Squat"), choices())
    }

    @Test
    fun `another account does not see the last one's lifts`() {
        answerLifts("Bench", "Squat")
        lifts.load(null)
        server.await("the lift") { lift() == "Bench" }
        signInAsAnother()
        answers.clear()
        lifts.load(null)
        server.await("the failure") { lifts.state.value.errorMessage != null }
        assertNull(lift())
        assertEquals(emptyList<String>(), choices())
    }

    @Test
    fun `another account does not see the last one's best efforts`() {
        val effort = BestEffortHistoryEffort("run", null, "run", "2026-12-20T10:00:00Z", 1.0, 1.0, 1, 2026, 1)
        val options = listOf(BestEffortOption("5k", "duration"))
        val history = BestEffortHistory("run", "5k", "duration", false, options = options, efforts = listOf(effort))
        answers["activities/best-efforts/run/5k"] =
            server.json.encodeToString(BestEffortHistory.serializer(), history)
        val bests = BestEffortsViewModel(activities).kept()
        bests.load("run", "5k")
        server.await("the efforts") { bests.state.value.history != null }
        signInAsAnother()
        answers.clear()
        bests.load("run", "5k")
        server.await("the failure") { bests.state.value.errorMessage != null }
        assertNull(bests.state.value.history)
    }

    // Live workouts

    private fun live(name: String) = "strength/workouts/$name/live"

    private fun answerLive(
        name: String,
        exercise: String = "Bench",
    ) {
        answers[live(name)] =
            """{"athlete":{"id":"$name","firstName":"$name","lastName":"L"},"name":"$name's workout",""" +
            """"startedAt":"2026-12-20T10:00:00Z","blocks":[{"exerciseName":"$exercise","sets":[]}]}"""
    }

    private val watched by lazy { LiveStrengthViewModel(strength, server.events).kept() }

    @Test
    fun `another live workout takes the last one away at once, also without a network`() {
        answerLive("Anna")
        answerLive("Bo")
        var athlete by mutableStateOf("Anna")
        compose.setContent { KondisTheme { LiveStrengthRoute(athlete, {}, {}, watched) } }
        awaitOnScreen("the workout") { watched.workout?.name == "Anna's workout" }
        compose.onNodeWithText("Anna's workout").assertExists()

        val late = hold(live("Bo"))
        compose.runOnIdle { athlete = "Bo" }
        awaitOnScreen("the request") { server.count("GET /api/v1/${live("Bo")}") == 1 }
        assertNull(watched.workout)
        compose.onNodeWithText("Anna's workout").assertDoesNotExist()
        compose.onNode(LOADING).assertExists()
        release(late)
        awaitOnScreen("the workout") { watched.workout?.name == "Bo's workout" }
        compose.onNodeWithText("Bo's workout").assertExists()

        // Nothing answers, as without a network.
        server.close()
        compose.runOnIdle { athlete = "Anna" }
        awaitOnScreen("the last one to go") { watched.workout == null }
        repeat(20) {
            server.settle(QUIET_MILLIS)
            compose.waitForIdle()
        }
        assertNull(watched.workout)
        assertFalse(watched.unavailable)
        compose.onNode(LOADING).assertExists()
    }

    @Test
    fun `a live workout whose screen is closing does not replace the one opened`() {
        answerLive("Anna")
        answerLive("Bo")
        val late = hold(live("Anna"))
        val _ = background.launch(Dispatchers.Main) { watched.watch("Anna") }
        awaitRequest(live("Anna"))
        val _ = background.launch(Dispatchers.Main) { watched.watch("Bo") }
        server.await("the workout") { watched.workout?.name == "Bo's workout" }
        release(late)
        assertEquals("Bo's workout", watched.workout?.name)

        // Anna's ends, and her screen hears of it.
        answers.remove(live("Anna"))
        server.requests.clear()
        server.await("the connection") { server.sockets.isNotEmpty() }
        server.settle()
        val progress = """{"workoutId":"Anna","workoutName":"A","setsDone":1,"setsPlanned":2}"""
        val news = """{"id":"l","status":"recording","startedAt":"2026-12-20T10:00:00Z","progress":$progress}"""
        server.send("""{"type":"live-strength.updated","userId":"u","live":$news}""")
        awaitRequest(live("Anna"))
        server.settle()
        assertFalse(watched.unavailable)
        assertEquals("Bo's workout", watched.workout?.name)
    }

    @Test
    fun `another account does not see the last one's live workout`() {
        answerLive("Anna")
        val visit = background.launch(Dispatchers.Main) { watched.watch("Anna") }
        server.await("the workout") { watched.workout?.name == "Anna's workout" }
        visit.cancel()
        signInAsAnother()
        val late = hold(live("Anna"))
        server.requests.clear()
        val _ = background.launch(Dispatchers.Main) { watched.watch("Anna") }
        awaitRequest(live("Anna"))
        assertNull(watched.workout)
        release(late)
        assertEquals("Anna's workout", watched.workout?.name)
    }

    // Activities

    private val page by lazy {
        val videos =
            ActivityVideoUploads(server.settings, server.apiFactory, TakeoutDocuments(server.context), activities)
        ActivityDetailViewModel(activities, server.events, strength, videos).kept()
    }

    private fun answerActivity(
        id: String,
        workoutId: String? = null,
    ) {
        val detail =
            ActivityDetail(
                id = id,
                sport = "run",
                name = id,
                description = null,
                excludeFromRankings = false,
                startedAt = "2026-12-20T10:00:00Z",
                timezoneOffsetMinutes = 60,
                metrics = null,
                createdAt = "2026-12-20T11:00:00Z",
                updatedAt = "2026-12-20T11:00:00Z",
                track = null,
                analysis = null,
                bestEfforts = null,
                matchedRouteCount = null,
                strength = workoutId?.let { StrengthSummary(60, 1, 5, 100.0, 0, workoutId = it) },
            )
        answers["activities/$id"] = server.json.encodeToString(ActivityDetail.serializer(), detail)
        answers["activities/$id/comments"] = """{"comments":[]}"""
    }

    private fun open(id: String) {
        page.load(id)
        server.await("the activity") {
            page.state.value.activity
                ?.id == id
        }
        server.settle()
    }

    @Test
    fun `an activity's failure does not show on the one opened since`() {
        answerActivity("b")
        val late = hold("activities/a")
        page.load("a")
        awaitRequest("activities/a")
        open("b")
        release(late)
        assertNull(page.state.value.errorMessage)
        assertNotNull(page.state.value.activity)
    }

    @Test
    fun `an activity deleted late does not close the one opened since`() {
        answerActivity("a")
        answerActivity("b")
        open("a")
        val late = hold("activities/a")
        server.requests.clear()
        page.delete()
        awaitRequest("activities/a")
        open("b")
        release(late)
        assertFalse(page.state.value.deleted)
        assertTrue(
            page.state.value.activity
                ?.id == "b",
        )
    }

    @Test
    fun `an activity saved late does not close the editor of the one opened since`() {
        answerActivity("a")
        answerActivity("b")
        open("a")
        val late = hold("activities/a")
        server.requests.clear()
        page.update(ActivityUpdate(name = "Edited"))
        awaitRequest("activities/a")
        open("b")
        release(late)
        assertFalse(page.state.value.saving)
        assertEquals(0, page.state.value.saves)
    }

    /** Holds back what [act] asks of activity a until b is open. The server refuses it. */
    private fun failLate(
        path: String,
        act: () -> Unit,
    ) {
        val late = hold(path)
        server.requests.clear()
        act()
        awaitRequest(path)
        page.load("b")
        idle()
        assertFalse(page.state.value.saving)
        assertFalse(page.state.value.deleting)
        release(late)
        assertNull(page.state.value.mutationError)
        assertNull(page.state.value.photoError)
        open("a")
    }

    @Test
    fun `what fails on an activity does not show on the one opened since`() {
        answerActivity("a")
        answerActivity("b")
        open("a")
        answers.remove("activities/a")
        failLate("activities/a/like") { page.setLiked(true) }
        failLate("activities/a") { page.update(ActivityUpdate(name = "Edited")) }
        failLate("activities/a") { page.delete() }
        failLate("activities/a/images/i") { page.deletePhoto("i") }
    }

    @Test
    fun `photos that failed on an activity do not show on the one opened since`() {
        answerActivity("a")
        answerActivity("b")
        open("a")
        // There is no such photo to read.
        page.uploadImages(listOf(Uri.parse("content://photos/1")))
        server.await("the failure") { page.state.value.failedPhotos != null }
        page.load("b")
        assertNull(page.state.value.failedPhotos)

        page.uploadImages(listOf(Uri.parse("content://photos/1")))
        open("a")
        assertNull(page.state.value.failedPhotos)
        assertFalse(page.state.value.uploadingPhotos)
    }

    @Test
    fun `the photos in processing are those of the activity that shows`() {
        answerActivity("a")
        answerActivity("b")
        answers["activities/a/images"] = IMAGE
        shadowOf(server.context.contentResolver).registerInputStreamSupplier(PHOTO) { byteArrayOf(1).inputStream() }
        open("a")
        page.uploadImages(listOf(PHOTO))
        server.await("the photo") { page.state.value.processingPhotoIds == setOf("i") }
        page.load("b")
        assertEquals(emptySet<String>(), page.state.value.processingPhotoIds)
        server.settle()
        assertEquals(emptySet<String>(), page.state.value.processingPhotoIds)
    }

    @Test
    fun `the sets of an activity's workout do not show on the one opened since`() {
        answerActivity("a", workoutId = "Anna")
        answerActivity("b", workoutId = "Bo")
        answerLive("Anna", exercise = "Bench")
        answerLive("Bo", exercise = "Squat")
        val late = hold(live("Anna"))
        page.load("a")
        awaitRequest(live("Anna"))
        open("b")
        release(late)
        assertEquals(
            listOf("Squat"),
            page.state.value.strengthBlocks
                ?.map { it.exerciseName },
        )
    }

    private companion object {
        const val QUIET_MILLIS = 50L
        val PHOTO: Uri = Uri.parse("content://photos/2")
        const val IMAGE = """{"id":"i"}"""
        val LOADING = hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)
    }
}
