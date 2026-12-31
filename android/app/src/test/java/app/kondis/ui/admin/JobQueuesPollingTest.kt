package app.kondis.ui.admin

import android.app.Application
import android.os.Looper
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.kondis.data.JobAdminRepository
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.ui.theme.KondisTheme
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/** When the job queue screen asks the server. Its view model lives on after the screen is gone, as in the app. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class JobQueuesPollingTest {
    @get:Rule
    val compose = createComposeRule()

    private val server = RealtimeTestServer()
    private val viewModels = ViewModelStore()
    private val app =
        object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
    private var open by mutableStateOf(true)

    /** The rounds asked for; each is one request for the queues and one for their history. */
    private val polls get() = server.count("GET /api/v1/jobs")

    private val showing get() = open && app.lifecycle.currentState == Lifecycle.State.RESUMED
    private val halfway get() = server.requests.lastOrNull { "/jobs" in it } == "GET /api/v1/jobs"

    init {
        server.api = { _, path ->
            when (path) {
                "/api/v1/jobs" -> QUEUES
                "/api/v1/jobs/history" -> """{"jobs":[]}"""
                else -> null
            }
        }
    }

    @After
    fun tearDown() {
        viewModels.clear()
        server.close()
    }

    private fun openScreen() {
        val viewModel =
            JobQueuesViewModel(JobAdminRepository(server.apiFactory, server.settings))
                .also { viewModels.put("jobs", it) }
        app.lifecycle.currentState = Lifecycle.State.RESUMED
        compose.setContent {
            KondisTheme {
                CompositionLocalProvider(LocalLifecycleOwner provides app) {
                    if (open) JobQueuesRoute(onBack = {}, viewModel = viewModel)
                }
            }
        }
        settle()
    }

    private fun settle() {
        compose.waitForIdle()
        server.settle(QUIET_MILLIS)
        // The history is asked for once the queues are here, which can take longer than that on a busy machine.
        // Once the screen is gone the round may be cut off between the two, and the history never asked for.
        if (showing && halfway) {
            server.await("the history") { !halfway }
            server.settle(QUIET_MILLIS)
        }
        compose.waitForIdle()
    }

    /** Lets time pass a second at a time, with every answer arriving at once. */
    private fun pass(seconds: Int) =
        repeat(seconds) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
            settle()
        }

    @Test
    fun `it asks every five seconds while the screen shows, and not after it is left`() {
        openScreen()
        assertEquals(1, polls)
        pass(20)
        assertEquals(5, polls)

        compose.runOnIdle { open = false }
        settle()
        pass(6)
        val left = polls
        pass(15)
        assertEquals(left, polls)

        compose.runOnIdle { open = true }
        settle()
        assertEquals(left + 1, polls)
        pass(10)
        assertEquals(left + 3, polls)
    }

    @Test
    fun `queues that could not be loaded are not said to be empty`() {
        val api = server.api
        server.api = { method, path -> if (path.endsWith("/history")) null else api(method, path) }
        openScreen()
        pass(6)
        compose.onNodeWithText("No jobs recorded yet").assertDoesNotExist()
        compose.onNodeWithText("Something went wrong. Please try again.").assertExists()

        server.api = api
        pass(5)
        compose.onNodeWithText("Something went wrong. Please try again.").assertDoesNotExist()
    }

    @Test
    fun `the queues for enrichment and rankings are listed when the server has them`() {
        val api = server.api
        server.api = { method, path ->
            if (path == "/api/v1/jobs") {
                QUEUES.dropLast(1) + ""","activityEnrichment":$QUEUE,"activityRanking":$QUEUE}"""
            } else {
                api(method, path)
            }
        }
        openScreen()
        listOf("Activity enrichment", "Rankings").forEach { name ->
            compose.onNode(hasScrollAction()).performScrollToNode(hasText(name))
        }
    }

    @Test
    fun `it stops while the app is in the background`() {
        openScreen()
        compose.runOnIdle { app.lifecycle.currentState = Lifecycle.State.CREATED }
        settle()
        pass(6)
        val hidden = polls
        pass(15)
        assertEquals(hidden, polls)

        compose.runOnIdle { app.lifecycle.currentState = Lifecycle.State.RESUMED }
        settle()
        assertEquals(hidden + 1, polls)
    }

    @Test
    fun `a rotation does not ask again`() {
        openScreen()
        pass(2)
        compose.runOnIdle { open = false }
        settle()
        compose.runOnIdle { open = true }
        settle()
        assertEquals(1, polls)
        pass(3)
        assertEquals(2, polls)
    }

    @Test
    fun `the refresh button asks at once, also after coming back`() {
        openScreen()
        compose.onNodeWithContentDescription("Refresh").performClick()
        settle()
        assertEquals(2, polls)

        compose.runOnIdle { open = false }
        settle()
        pass(6)
        compose.runOnIdle { open = true }
        settle()
        val back = polls
        compose.onNodeWithContentDescription("Refresh").performClick()
        settle()
        assertEquals(back + 1, polls)
    }

    private companion object {
        const val QUIET_MILLIS = 250L
        const val QUEUE =
            """{"jobCounts":{"active":0,"queued":0,"deferred":0,"ready":0,"failed":0,"total":0},""" +
                """"queueStatus":{"paused":false}}"""
        const val QUEUES =
            """{"activityParsing":$QUEUE,"backgroundTask":$QUEUE,"imageProcessing":$QUEUE,"storage":$QUEUE}"""
    }
}
