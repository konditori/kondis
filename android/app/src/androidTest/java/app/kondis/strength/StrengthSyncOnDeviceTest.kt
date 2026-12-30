package app.kondis.strength

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkInfo
import androidx.work.WorkManager
import app.kondis.KondisApplication
import app.kondis.MainActivity
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.settings.SettingsRepository
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** Strength edits made while the server is down, with the app's own WorkManager, database and lifecycle. */
@RunWith(AndroidJUnit4::class)
class StrengthSyncOnDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as KondisApplication
    private val settings = SettingsRepository(app, SecureSessionStore(app))
    private val work = WorkManager.getInstance(app)
    private lateinit var workout: String

    @Volatile
    private var down = false

    /** The weights of the edits the server took, in order, also of one that came twice. */
    private val taken = CopyOnWriteArrayList<String>()
    private val server =
        MockWebServer().apply {
            dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest) = answer(request)
                }
        }

    @Before
    fun setUp() {
        // WorkManager waits for a network that Android finds to work, although the server here is on the device.
        assumeTrue("The device has no working network", happens(::hasNetwork))
        check(happens { !showing() }) { "The app of the test before still shows" }
        clearSyncs()
        server.start()
        workout =
            runBlocking {
                settings.setServerUrl(server.url("/").toString().trimEnd('/'))
                settings.setSession("token", "strength-sync-test-user", "user")
                app.strengthRepository.get().start()
            }
    }

    @After
    fun tearDown() {
        down = false
        clearSyncs()
        runBlocking {
            // Takes the workout's notification and alarms away.
            if (::workout.isInitialized) app.strengthRepository.get().discard(workout)
            settings.setAccessToken(null)
        }
        server.close()
    }

    @Test
    fun theNextEditSendsTheOneThatFailed() {
        failOnce("100.0")

        edit("105.0")

        awaitSecondSync()
        assertEquals(listOf("100.0", "105.0"), taken)
    }

    @Test
    fun openingTheAppSendsTheEditThatFailed() {
        failOnce("100.0")

        ActivityScenario.launch(MainActivity::class.java).use {
            awaitSecondSync()
            assertEquals(listOf("100.0"), taken)
        }
    }

    /** Makes an edit while the server is down, and brings the server back once WorkManager waits to try again. */
    private fun failOnce(weight: String) {
        down = true
        edit(weight)
        check(happens { syncs(SYNC).any { it.state == WorkInfo.State.ENQUEUED && it.runAttemptCount > 0 } }) {
            "The first sync did not fail: ${syncs(SYNC)}"
        }
        assertEquals(emptyList<String>(), taken)
        down = false
    }

    /** The first sync tries again by itself after half a minute, so what counts is that the second one ran. */
    private fun awaitSecondSync() =
        check(happens { syncs(SYNC_NOW).any { it.state == WorkInfo.State.SUCCEEDED } }) {
            "No second sync: ${syncs(SYNC)}, ${syncs(SYNC_NOW)}"
        }

    private fun edit(weight: String) =
        runBlocking {
            val set = StrengthSet("set", 1.0, weightKg = weight.toDouble())
            app.strengthRepository.get().edit(workout, listOf(setUpsert("block", set)))
        }

    private fun answer(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath.removePrefix("/api/v1/")
        return when {
            down -> MockResponse(code = 503)
            path == "strength/workouts/active" -> MockResponse(body = """{"active":${document(workout)}}""")
            path == "strength/workouts" && request.method == "POST" -> MockResponse(body = document(id(request)))
            path.endsWith("/ops") -> MockResponse(body = take(request))
            path == "strength/workouts/$workout" && request.method == "DELETE" -> MockResponse(code = 204)
            path == "strength/workouts/$workout" -> MockResponse(body = document(workout))
            else -> MockResponse(code = 404)
        }
    }

    private fun json(request: RecordedRequest) = strengthJson.parseToJsonElement(request.body!!.utf8()).jsonObject

    private fun id(request: RecordedRequest) = json(request).getValue("id").jsonPrimitive.content

    private fun take(request: RecordedRequest): String {
        val edits = json(request).getValue("ops").jsonArray
        taken +=
            edits.map {
                it.jsonObject
                    .getValue("weightKg")
                    .jsonPrimitive.content
            }
        return """{"revision":${taken.size},"applied":[]}"""
    }

    private fun document(id: String): String {
        val block = StrengthBlock("block", "squat", 1.0, sets = listOf(StrengthSet("set", 1.0)))
        val workout = StrengthWorkout(id, "Legs", "active", START, revision = taken.size, blocks = listOf(block))
        return strengthJson.encodeToString(
            StrengthDocument.serializer(),
            StrengthDocument(workout, StrengthContext()),
        )
    }

    private fun syncs(name: String) = work.getWorkInfosForUniqueWork(name).get()

    private fun clearSyncs() {
        for (name in listOf(SYNC, SYNC_NOW)) {
            work
                .cancelUniqueWork(name)
                .result
                .get()
        }
        work.pruneWork().result.get()
    }

    private fun hasNetwork(): Boolean {
        val connectivity = app.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = connectivity.getNetworkCapabilities(connectivity.activeNetwork) ?: return false
        return network.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    private fun showing(): Boolean {
        var showing = false
        instrumentation.runOnMainSync {
            showing =
                ProcessLifecycleOwner
                    .get()
                    .lifecycle.currentState
                    .isAtLeast(Lifecycle.State.STARTED)
        }
        return showing
    }

    /** Whether [condition] comes true, for as long as a slow emulator may need. */
    private fun happens(condition: () -> Boolean): Boolean {
        val until = System.nanoTime() + 60_000_000_000
        while (!condition()) {
            if (System.nanoTime() > until) return false
            Thread.sleep(50)
        }
        return true
    }

    private companion object {
        const val SYNC = "strength-ops"
        const val START = "2026-12-20T10:00:00Z"
    }
}
