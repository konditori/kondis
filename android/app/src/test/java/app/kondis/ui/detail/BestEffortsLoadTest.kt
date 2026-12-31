package app.kondis.ui.detail

import android.app.Application
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.model.BestEffortHistory
import app.kondis.model.BestEffortHistoryEffort
import app.kondis.model.BestEffortOption
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class BestEffortsLoadTest {
    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val viewModels = ViewModelStore()
    private val bests =
        BestEffortsViewModel(
            ActivityRepository(
                server.context,
                database.activityDao(),
                server.apiFactory,
                server.settings,
                server.json,
                ImageLoader(server.context, server.apiFactory, server.settings),
            ),
        ).also { viewModels.put("bests", it) }

    @After
    fun tearDown() {
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun history(type: String): String {
        val effort =
            BestEffortHistoryEffort("$type-run", null, "run", "2026-12-20T10:00:00Z", 1.0, 1.0, 1, 2026, 1)
        val options = listOf("5k", "10k").map { BestEffortOption(it, "duration") }
        return server.json.encodeToString(
            BestEffortHistory.serializer(),
            BestEffortHistory("run", type, "duration", false, options = options, efforts = listOf(effort)),
        )
    }

    private fun shown() =
        bests.state.value.history
            ?.efforts
            ?.map { it.activityId }

    @Test
    fun `a slow answer for one effort does not replace a newer one's`() {
        val hold = CountDownLatch(1)
        server.api = { _, path ->
            if (path.endsWith("5k")) hold.await(20, TimeUnit.SECONDS)
            history(path.substringAfterLast('/'))
        }
        bests.load("run", "5k")
        server.await("the first request") { server.requests.isNotEmpty() }
        bests.load("run", "10k")
        server.await("the second answer") { shown() == listOf("10k-run") }

        hold.countDown()
        server.settle()

        assertEquals(listOf("10k-run"), shown())
    }

    @Test
    fun `an effort that cannot be loaded does not show another one's list, and leaves the choice`() {
        server.api = { _, path -> if (path.endsWith("5k")) history("5k") else null }
        bests.load("run", "5k")
        server.await("the answer") { shown() == listOf("5k-run") }

        bests.load("run", "10k")
        server.await("the failure") { bests.state.value.errorMessage != null }

        assertEquals(emptyList<String>(), shown())
        assertEquals(
            listOf("5k", "10k"),
            bests.state.value.history
                ?.options
                ?.map { it.type },
        )
    }
}
