package app.kondis.ui.detail

import android.app.Application
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import app.kondis.model.ActivityDetail
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import app.kondis.takeout.TakeoutDocuments
import app.kondis.video.ActivityVideoUploads
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** How an open activity keeps up with its server. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityDetailRealtimeTest {
    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val viewModels = ViewModelStore()

    /** The activity's name on the server, or null while the server answers nothing. */
    @Volatile
    private var name: String? = "old"
    private val loads get() = server.count("GET /api/v1/activities/a")

    init {
        server.api = { _, path ->
            when (path) {
                "/api/v1/activities/a" -> name?.let(::activity)
                "/api/v1/activities/a/comments" -> name?.let { """{"comments":[],"nextCursor":null}""" }
                else -> null
            }
        }
    }

    @After
    fun tearDown() {
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun activity(name: String) =
        server.json.encodeToString(
            ActivityDetail.serializer(),
            ActivityDetail(
                id = "a",
                sport = "running",
                name = name,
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
            ),
        )

    private fun open(): ActivityDetailViewModel {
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
        val videos =
            ActivityVideoUploads(server.settings, server.apiFactory, TakeoutDocuments(server.context), activities)
        return ActivityDetailViewModel(activities, server.events, strength, videos)
            .also { viewModels.put("activity", it) }
            .apply { load("a") }
    }

    @Test
    fun `an activity opened with the connection up loads once`() {
        val activity = open()
        server.await("the activity") {
            activity.state.value.activity
                ?.name == "old" && server.sockets.size == 1
        }
        server.settle()
        assertEquals(1, loads)
        assertEquals(1, server.count("GET /api/v1/activities/a/comments"))
    }

    @Test
    fun `a connection that comes late or comes back brings the activity up to date`() {
        server.down = true
        val activity = open()
        server.await("the activity") {
            activity.state.value.activity
                ?.name == "old"
        }
        server.settle(2_100)
        name = "edited"
        server.down = false
        server.await("the edit") {
            activity.state.value.activity
                ?.name == "edited"
        }

        name = "edited again"
        server.sockets.single().close(1001, "Restarting")
        server.await("the second edit") {
            activity.state.value.activity
                ?.name == "edited again"
        }
    }

    @Test
    fun `an activity that could not be loaded loads once the connection is back`() {
        server.down = true
        name = null
        val activity = open()
        server.await("the failure") { activity.state.value.errorMessage != null }
        name = "old"
        server.down = false
        server.await("the activity") {
            activity.state.value.activity
                ?.name == "old" && activity.state.value.errorMessage == null
        }
    }

    @Test
    fun `a failed refresh keeps the activity and the next event tries again`() {
        val activity = open()
        server.await("the activity") {
            activity.state.value.activity
                ?.name == "old" && server.sockets.size == 1
        }
        server.settle()
        name = null
        server.send(UPDATED)
        server.await("the failed refresh") { loads == 2 }
        server.settle()
        assertEquals(
            "old",
            activity.state.value.activity
                ?.name,
        )
        name = "edited"
        server.send(UPDATED)
        server.await("the edit") {
            activity.state.value.activity
                ?.name == "edited"
        }
    }

    private companion object {
        const val UPDATED = """{"type":"activity.updated","activity":{"id":"a"}}"""
    }
}
