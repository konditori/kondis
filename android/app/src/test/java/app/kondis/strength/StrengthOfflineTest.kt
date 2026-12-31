package app.kondis.strength

import android.app.Application
import android.content.Context
import androidx.core.content.edit
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import androidx.work.Configuration
import androidx.work.WorkManager
import androidx.work.impl.WorkManagerImpl
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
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
import org.robolectric.annotation.Config
import java.time.Duration
import java.time.Instant

/** What a workout does while the server is out of reach, as it often is in a gym. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class StrengthOfflineTest {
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
    private val squat = StrengthExercise("squat", "Squat", equipment = "barbell", measure = "weight_reps")

    init {
        // It keeps the syncs that are asked for to itself: no test here is about them.
        WorkManager.initialize(
            server.context,
            Configuration
                .Builder()
                .setExecutor {}
                .setTaskExecutor {}
                .build(),
        )
        val started = Instant.now().minus(Duration.ofHours(1)).toString()
        val planned = StrengthSet("set", 1.0, targetWeightKg = 100.0, targetReps = 5)
        val workout =
            StrengthWorkout(
                "own",
                "Legs",
                "active",
                started,
                blocks = listOf(StrengthBlock("b", "squat", 1.0, sets = listOf(planned))),
            )
        val document = StrengthDocument(workout, StrengthContext(exercises = listOf(squat)))
        val cache =
            StrengthCache(
                server.accountKey,
                strengthJson.encodeToString(StrengthDocument.serializer(), document),
                strengthJson.encodeToString(StrengthCatalog.serializer(), StrengthCatalog(listOf(squat))),
            )
        runBlocking { database.strengthDao().save(cache) }
    }

    @After
    fun tearDown() {
        screen.cancel()
        viewModels.clear()
        server.close()
        database.close()
        WorkManagerImpl.setDelegate(null)
    }

    private fun workout() =
        runBlocking { database.strengthDao().get(server.accountKey) }!!
            .document!!
            .let { strengthJson.decodeFromString<StrengthDocument>(it).workout }

    @Test
    fun `an exercise added offline starts the idle reminder's clock again`() {
        val idle = server.context.getSharedPreferences("strength_idle", Context.MODE_PRIVATE)
        val anHourAgo = System.currentTimeMillis() - 3_600_000
        idle.edit(commit = true) { putLong("since", anHourAgo) }

        runBlocking { repository.addExercise("squat", copy = false) }

        assertTrue(idle.getLong("since", 0) > anHourAgo + 3_000_000)
    }

    @Test
    fun `open sets stay open when the workout could not be finished`() {
        val viewModel = StrengthViewModel(repository, server.settings, server.events)
        viewModels.put("workout", viewModel)
        screen.launch { viewModel.snapshot.collect {} }
        server.await("the workout") { viewModel.snapshot.value.document != null }

        viewModel.finish("Legs", "", StrengthCheckIn(), complete = true) {}
        server.await("the failure") { viewModel.error.value != null }

        val set =
            workout()
                .blocks
                .single()
                .sets
                .single()
        assertEquals(null, set.completedAt)
        assertEquals(null, set.weightKg)
    }
}
