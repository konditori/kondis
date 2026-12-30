package app.kondis.strength

import android.app.Application
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import androidx.work.Configuration
import androidx.work.impl.WorkManagerImpl
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** The sets a phone copies when an exercise is added: the stored ones at once, then those of the server's last session. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class StrengthAddExerciseTest {
    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val dao = database.strengthDao()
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
    private val background = CoroutineScope(Dispatchers.Default)
    private lateinit var workout: StrengthViewModel

    /** The exercises' last sessions on the server, as weights and reps. */
    private val sessions = ConcurrentHashMap<String, List<Pair<Double, Int>>>()

    /** Holds back the answers about an exercise's history. */
    @Volatile
    private var answer = CountDownLatch(0)

    /** The server answers these requests with an error. */
    @Volatile
    private var broken = false

    /** The workout as the server has it once it took the phone's edits. */
    @Volatile
    private var taken = strengthJson.decodeFromString<StrengthDocument>(DOCUMENT)

    init {
        WorkManagerImpl.setDelegate(WorkManagerImpl(server.context, Configuration.Builder().build()))
        server.api = { _, path ->
            when (path) {
                "/api/v1/strength/workouts/active" -> """{"active":$DOCUMENT}"""
                "/api/v1/strength/workouts" -> """{"workouts":[]}"""
                "/api/v1/strength/exercises" -> """[${exercise("bench")},${exercise("squat")}]"""
                "/api/v1/strength/routines" -> "[]"
                "/api/v1/strength/workouts/own/ops" -> takeEdits()
                "/api/v1/strength/workouts/own" -> strengthJson.encodeToString(taken)
                else -> history(path.removeSurrounding("/api/v1/strength/exercises/", "/context"))
            }
        }
    }

    @After
    fun tearDown() {
        answer.countDown()
        screen.cancel()
        background.cancel()
        viewModels.clear()
        server.await("the histories") { !loading() }
        server.close()
        database.close()
        WorkManagerImpl.setDelegate(null)
    }

    private fun exercise(id: String) =
        """{"id":"$id","name":"$id","equipment":"barbell","measure":"weight_reps","useCount":1}"""

    private fun history(id: String): String? {
        // What the lifter did last when they asked, however late the answer.
        val session = sessions[id]
        answer.await(20, TimeUnit.SECONDS)
        if (broken) return null
        val sets = session?.joinToString { (kg, reps) -> """{"kind":"working","weightKg":$kg,"reps":$reps}""" }
        val previous = sets?.let { """{"exerciseId":"$id","sets":[$it]}""" }
        val heaviest = session?.maxOf { it.first }
        val bests = """{"exerciseId":"$id","heaviestKg":$heaviest}"""
        return """{"exercise":${exercise(id)},"previous":$previous,"bests":$bests}"""
    }

    private fun takeEdits(): String {
        taken = taken.copy(workout = pending().fold(taken.workout, ::applyStrengthOp))
        return """{"revision":2,"applied":[]}"""
    }

    /** The edits that wait to be sent; for the server's threads and [run], not for the main thread. */
    private fun pending() =
        runBlocking { dao.pending(server.accountKey, "own") }
            .map { strengthJson.decodeFromString<JsonObject>(it.payload) }

    private fun open() {
        workout = StrengthViewModel(repository, server.settings, server.events)
        viewModels.put("workout", workout)
        screen.launch { workout.snapshot.collect {} }
        server.await("the workout") {
            workout.snapshot.value.document != null &&
                workout.snapshot.value.catalog.exercises
                    .isNotEmpty()
        }
        server.settle()
        server.requests.clear()
    }

    /** Runs [block] beside the main thread, which goes on meanwhile. */
    private fun <T> run(block: suspend () -> T): T {
        val result = background.async { block() }
        server.await("the result") { result.isCompleted }
        return result.getCompleted()
    }

    private fun loading() =
        repository.histories.coroutineContext.job.children
            .any()

    /** Adds the exercise and waits until the workout shows it, which must not take an answer from the server. */
    private fun add(
        id: String,
        copy: Boolean = true,
    ) {
        val before = blocks().size
        server.await("the last action") { !workout.busy.value }
        workout.addExercise(id, copy)
        server.await("the exercise") { blocks().size == before + 1 }
    }

    private fun addAndLoad(
        id: String,
        copy: Boolean = true,
    ) {
        add(id, copy)
        loaded()
    }

    /** Waits until the screen shows what the server's answers changed, if anything. */
    private fun loaded() {
        server.await("the histories") { !loading() }
        val stored = stored(server.accountKey)
        server.await("the screen") { workout.snapshot.value.document == stored }
    }

    private fun stored(account: String) =
        run { dao.get(account) }?.document?.let { strengthJson.decodeFromString<StrengthDocument>(it) }

    private fun blocks() =
        workout.snapshot.value.document
            ?.workout
            ?.blocks
            .orEmpty()

    /** The sets of the last exercise. */
    private fun sets() = blocks().last().sets.map { it.weightKg to it.reps }

    private fun history(vararg sets: Pair<Double, Int>) = sets.toList()

    /** Leaves the phone with the history of a session that others have followed since. */
    private fun storeOldSession() {
        sessions["bench"] = OLD
        open()
        addAndLoad("bench")
        assertEquals(OLD, sets())
        // Next week's workout, which knows nothing of the exercise yet.
        run {
            val cache = checkNotNull(dao.get(server.accountKey))
            dao.clear(server.accountKey, "own")
            dao.save(cache.copy(document = DOCUMENT))
        }
        server.await("the next workout") { workout.snapshot.value.document != null && blocks().isEmpty() }
        sessions["bench"] = NEW
        server.requests.clear()
    }

    @Test
    fun `copies the last session every week, not the first one seen`() {
        open()
        for (week in 1..4) {
            sessions["bench"] = history(50.0 + week to 5, 50.0 + week to 4 + week)
            addAndLoad("bench")
            assertEquals(sessions["bench"], sets())
            assertEquals(week, server.count("GET /api/v1/strength/exercises/bench/context"))
        }
    }

    @Test
    fun `shows the stored sets at once and the last session's when the server answers`() {
        storeOldSession()
        answer = CountDownLatch(1)
        add("bench")
        assertEquals(OLD, sets())
        val open = blocks().last().sets.first()

        answer.countDown()
        loaded()
        assertEquals(NEW, sets())
        // The keypad may be open on it.
        assertEquals(
            open.id,
            blocks()
                .last()
                .sets
                .first()
                .id,
        )
        assertEquals(listOf(1.0, 2.0, 3.0), blocks().last().sets.map { it.position })
        assertEquals(62.5, bests("bench"))
    }

    private fun bests(id: String) =
        workout.snapshot.value.document
            ?.context
            ?.bests
            ?.single { it.exerciseId == id }
            ?.heaviestKg

    @Test
    fun `the server gets the sets that the screen shows`() {
        storeOldSession()
        sessions["bench"] = history(62.5 to 4)
        addAndLoad("bench")
        assertEquals(listOf(62.5 to 4), sets())
        run { repository.syncPending() }
        assertEquals(blocks(), taken.workout.blocks)
    }

    @Test
    fun `an answer after the stored sets were sent still corrects them`() {
        storeOldSession()
        answer = CountDownLatch(1)
        add("bench")
        run { repository.syncPending() }
        assertEquals(
            OLD,
            taken.workout.blocks
                .single()
                .sets
                .map { it.weightKg to it.reps },
        )
        answer.countDown()
        loaded()
        assertEquals(NEW, sets())
        run { repository.syncPending() }
        assertEquals(blocks(), taken.workout.blocks)
    }

    @Test
    fun `an answer that says nothing new changes nothing`() {
        storeOldSession()
        sessions["bench"] = OLD
        addAndLoad("bench")
        assertEquals(OLD, sets())
        assertEquals(1 + OLD.size, run { dao.pending(server.accountKey, "own") }.size)
    }

    @Test
    fun `without a network the stored sets stay`() {
        storeOldSession()
        server.close()
        addAndLoad("bench")
        assertEquals(OLD, sets())
        // One never done on this phone gets an empty set.
        addAndLoad("squat")
        assertEquals(listOf(null to null), sets())
        assertNull(workout.error.value)
    }

    @Test
    fun `an error leaves the stored sets`() {
        storeOldSession()
        broken = true
        addAndLoad("bench")
        assertEquals(OLD, sets())
        assertNull(workout.error.value)
    }

    @Test
    fun `an answer after more than five seconds changes nothing`() {
        storeOldSession()
        answer = CountDownLatch(1)
        val added = System.nanoTime()
        add("bench")
        loaded()
        // The request would otherwise go on until it times out, after ten.
        assertTrue(System.nanoTime() - added in 4_500_000_000..9_500_000_000)
        answer.countDown()
        server.settle()
        assertEquals(OLD, sets())
        assertEquals(1 + OLD.size, run { dao.pending(server.accountKey, "own") }.size)
    }

    @Test
    fun `sets changed before the answer stay as they are`() {
        val changes =
            listOf<Pair<List<Pair<Double?, Int?>>, (StrengthBlock) -> Unit>>(
                listOf(80.0 to 5, 40.0 to 5) to { workout.edit(it, it.sets.first().copy(weightKg = 80.0)) },
                listOf(40.0 to 5, 40.0 to 5) to { assertNull(workout.toggle(it, it.sets.first())) },
                listOf(40.0 to 5) to { workout.removeSet(it.sets.first().id) },
                listOf(40.0 to 5, 40.0 to 5, 40.0 to 5) to { workout.addSet(it, "working") },
            )
        storeOldSession()
        for ((expected, change) in changes) {
            answer = CountDownLatch(1)
            // The stored history is the old one each time, as when each were the first since.
            forget()
            add("bench")
            val block = blocks().last()
            change(block)
            server.await("the change") { blocks().last() != block }
            val changed = blocks().last()
            answer.countDown()
            loaded()
            assertEquals(expected, sets())
            assertEquals(changed, blocks().last())
            // The answer did come, for the next time.
            assertEquals(62.5, bests("bench"))
        }
    }

    private fun forget() {
        val old =
            StrengthExerciseContext(
                StrengthExercise("bench", "bench", "barbell", "weight_reps"),
                PreviousStrengthSession(
                    "bench",
                    OLD.map { (kg, reps) -> PreviousStrengthSet("working", kg, reps = reps) },
                ),
                StrengthBests("bench"),
            )
        run {
            val cache = checkNotNull(dao.get(server.accountKey))
            val catalog = strengthJson.decodeFromString<StrengthCatalog>(cache.catalog)
            val document = strengthJson.decodeFromString<StrengthDocument>(checkNotNull(cache.document))
            dao.save(
                cache.copy(
                    document = strengthJson.encodeToString(document.copy(context = StrengthContext())),
                    catalog = strengthJson.encodeToString(catalog.copy(contexts = mapOf("bench" to old))),
                ),
            )
        }
    }

    @Test
    fun `an exercise removed before the answer stays away`() {
        storeOldSession()
        answer = CountDownLatch(1)
        add("bench")
        workout.removeExercise(blocks().last().id)
        server.await("it to go") { blocks().isEmpty() }
        answer.countDown()
        loaded()
        assertEquals(emptyList<StrengthBlock>(), blocks())
    }

    @Test
    fun `two exercises added one after the other both get their last session`() {
        storeOldSession()
        sessions["squat"] = history(100.0 to 3)
        answer = CountDownLatch(1)
        add("bench")
        add("squat")
        assertEquals(listOf("bench", "squat"), blocks().map { it.exerciseId })
        answer.countDown()
        loaded()
        assertEquals(NEW, blocks().first().sets.map { it.weightKg to it.reps })
        assertEquals(listOf(100.0 to 3), sets())
        assertEquals(
            setOf("bench", "squat"),
            workout.snapshot.value.catalog.contexts.keys,
        )
    }

    @Test
    fun `without copying there is one empty set, and the bests are still loaded`() {
        storeOldSession()
        answer = CountDownLatch(1)
        add("bench", copy = false)
        assertEquals(listOf(null to null), sets())
        answer.countDown()
        loaded()
        assertEquals(listOf(null to null), sets())
        assertEquals(62.5, bests("bench"))
    }

    @Test
    fun `an exercise new to this phone gets its sets when the server answers, and one never done an empty set`() {
        sessions["bench"] = NEW
        open()
        answer = CountDownLatch(1)
        add("bench")
        assertEquals(listOf(null to null), sets())
        answer.countDown()
        loaded()
        assertEquals(NEW, sets())
        addAndLoad("squat")
        assertEquals(listOf(null to null), sets())
    }

    @Test
    fun `edits not sent yet stay, before the added exercise`() {
        storeOldSession()
        addAndLoad("squat")
        val set = blocks().last().sets.single()
        workout.edit(blocks().last(), set.copy(weightKg = 90.0, reps = 2))
        server.await("the edit") { sets() == listOf(90.0 to 2) }
        addAndLoad("bench")
        assertEquals(listOf(90.0 to 2), blocks().first().sets.map { it.weightKg to it.reps })
        assertEquals(NEW, sets())
        val sequence = run { dao.pending(server.accountKey, "own") }.map { it.sequence }
        assertEquals(sequence.distinct().sorted(), sequence)
    }

    @Test
    fun `an answer after switching accounts goes to the account that asked`() {
        storeOldSession()
        val own = server.accountKey
        val other = own.replace("user-1", "user-2")
        val catalog = strengthJson.encodeToString(StrengthCatalog.serializer(), StrengthCatalog())
        run { dao.save(StrengthCache(other, DOCUMENT, catalog)) }
        answer = CountDownLatch(1)
        add("bench")
        run { server.settings.setAccessToken(null) }
        run { server.settings.setSession("other", "user-2", "user") }
        server.await("the other account") { blocks().isEmpty() }
        answer.countDown()
        server.await("the histories") { !loading() }
        assertEquals(StrengthCache(other, DOCUMENT, catalog), run { dao.get(other) })
        assertEquals(emptyList<PendingStrengthOp>(), run { dao.pending(other, "own") })
        val sets =
            stored(own)
                ?.workout
                ?.blocks
                ?.single()
                ?.sets
        assertEquals(NEW, sets?.map { it.weightKg to it.reps })
    }

    @Test
    fun `an answer after signing out and leaving the screen is there when they return`() {
        storeOldSession()
        val own = server.accountKey
        answer = CountDownLatch(1)
        add("bench")
        viewModels.clear()
        run { server.settings.setAccessToken(null) }
        answer.countDown()
        server.await("the histories") { !loading() }
        val sets =
            stored(own)
                ?.workout
                ?.blocks
                ?.single()
                ?.sets
        assertEquals(NEW, sets?.map { it.weightKg to it.reps })
    }

    private companion object {
        val OLD = listOf(40.0 to 5, 40.0 to 5)
        val NEW = listOf(60.0 to 5, 60.0 to 5, 62.5 to 4)
        val DOCUMENT =
            strengthJson.encodeToString(
                StrengthDocument.serializer(),
                StrengthDocument(
                    StrengthWorkout("own", "Legs", "active", "2026-12-20T10:00:00Z", revision = 1),
                    StrengthContext(),
                ),
            )
    }
}
