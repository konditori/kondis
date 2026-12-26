package app.kondis.recording

import app.kondis.data.remote.KondisApi
import app.kondis.data.remote.LiveActivityCreateRequest
import app.kondis.data.remote.LiveActivityPointsRequest
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.MediaType.Companion.toMediaType
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import java.time.Instant
import java.util.Collections

class LiveTrackerTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val startedAt = Instant.parse("2026-12-23T06:00:00Z")
    private val requests = Collections.synchronizedList(mutableListOf<String>())
    private val created = Collections.synchronizedList(mutableListOf<LiveActivityCreateRequest>())
    private val sequences = Collections.synchronizedList(mutableListOf<Int>())
    private lateinit var server: MockWebServer
    private lateinit var tracker: LiveTracker
    private lateinit var api: KondisApi

    @Volatile
    private var failing = false
    private var now = 0L

    @Before
    fun setUp() {
        server = MockWebServer()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.url.encodedPath.removePrefix("/api/v1/live-activities")
                    requests += "${request.method} $path"
                    val body = request.body?.utf8().orEmpty()
                    // A failing server still stores what it got: only its answer is lost.
                    if (path == "") created += json.decodeFromString<LiveActivityCreateRequest>(body)
                    if (failing) return MockResponse(code = 503)
                    if (path.endsWith("/points")) {
                        sequences += json.decodeFromString<LiveActivityPointsRequest>(body).points.map { it.sequence }
                    }
                    return MockResponse(body = """{"id":"live1","lastSequence":${sequences.maxOrNull() ?: 0}}""")
                }
            }
        server.start()
        api =
            Retrofit
                .Builder()
                .baseUrl(server.url("/api/v1/"))
                .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
                .build()
                .create(KondisApi::class.java)
        tracker = LiveTracker(api = { api }, now = { now })
    }

    @After
    fun tearDown() = server.close()

    @Test
    fun `sends all points it is behind with, each once`() =
        runTest {
            tracker.start("run", startedAt)
            tracker.sync(recording(250))
            tracker.sync(recording(260))

            assertEquals((1..260).toList(), sequences)
            assertEquals(listOf("POST ") + List(4) { "POST /live1/points" }, requests)
        }

    @Test
    fun `is due every ten seconds, and only with something to send`() =
        runTest {
            assertFalse(tracker.syncDue(recording(5)))
            tracker.start("run", startedAt)
            now += 9_999
            assertFalse(tracker.syncDue(recording(5)))
            now += 1
            assertFalse(tracker.syncDue(recording(0)))
            assertTrue(tracker.syncDue(recording(5)))
            tracker.sync(recording(5))
            now += 10_000
            assertFalse(tracker.syncDue(recording(5)))
            assertTrue(tracker.syncDue(recording(6)))
        }

    @Test
    fun `waits longer while the server cannot be reached, and creates one live activity`() =
        runTest {
            failing = true
            assertTrue(runCatching { tracker.start("run", startedAt) }.isFailure)
            val waits =
                List(5) {
                    val failedAt = now
                    while (!tracker.syncDue(recording(1))) now += 1_000
                    assertTrue(runCatching { tracker.sync(recording(1)) }.isFailure)
                    now - failedAt
                }
            assertEquals(listOf(10_000L, 20_000L, 40_000L, 60_000L, 60_000L), waits)

            failing = false
            now += 60_000
            tracker.sync(recording(1))
            now += 10_000
            assertTrue(tracker.syncDue(recording(2)))
            assertEquals(7, created.size)
            assertEquals(1, created.distinct().size)
        }

    @Test
    fun `a sync during another does nothing, and a state change waits for it`() =
        runTest {
            val connected = CompletableDeferred<Unit>()
            tracker.start("run", startedAt)
            var calls = 0
            val slow =
                LiveTracker(
                    api = {
                        if (calls++ == 1) connected.await()
                        api
                    },
                    now = { now },
                )
            slow.start("run", startedAt)
            requests.clear()
            val first = launch { slow.sync(recording(3)) }
            testScheduler.runCurrent()
            now += 60_000
            assertFalse(slow.syncDue(recording(4)))
            slow.sync(recording(4))
            assertEquals(emptyList<String>(), requests)
            val pause = launch { slow.updateState("paused", recording(4)) }
            connected.complete(Unit)
            joinAll(first, pause)

            assertEquals(listOf(1, 2, 3, 4), sequences)
            assertEquals(listOf("POST /live1/points", "POST /live1/points", "PATCH /live1"), requests)
        }

    @Test
    fun `a recording that was never created is not created after it is discarded`() =
        runTest {
            failing = true
            assertTrue(runCatching { tracker.start("run", startedAt) }.isFailure)
            failing = false
            tracker.discard()
            now += 60_000

            assertFalse(tracker.syncDue(recording(1)))
            assertEquals(listOf("POST "), requests)
        }

    @Test
    fun `a new recording does not go to the live activity of the last one`() =
        runTest {
            tracker.start("run", startedAt)
            failing = true
            assertTrue(runCatching { tracker.start("ride", startedAt.plusSeconds(60)) }.isFailure)

            assertEquals(null, tracker.liveActivityId)
            assertEquals(2, created.map { it.clientSessionId }.distinct().size)
        }

    @Test
    fun `a recording that goes on after a restart goes on in its live activity`() =
        runTest {
            tracker.start("ride", startedAt, "session-1")
            tracker.sync(recording(3))
            val restored = recording(3).copy(sport = "ride", liveSessionId = "session-1")
            val restarted = LiveTracker(api = { api }, now = { now }, restored = restored)

            assertTrue(restarted.syncDue(restored))
            restarted.sync(recording(5))
            restarted.updateState("ended", recording(5))

            assertEquals(1, created.distinct().size)
            assertEquals((1..5).toList(), sequences)
            assertEquals(listOf("POST ", "POST /live1/points", "PATCH /live1"), requests.takeLast(3))
        }

    @Test
    fun `a recording discarded after a restart is discarded on the server too`() =
        runTest {
            val restored = recording(3).copy(mode = RecordingMode.Paused, liveSessionId = "session-1")
            val restarted = LiveTracker(api = { api }, now = { now }, restored = restored)

            restarted.discard()

            assertEquals(listOf("session-1"), created.map { it.clientSessionId })
            assertEquals(listOf("POST ", "DELETE /live1"), requests)
        }

    private fun recording(points: Int) =
        RecordingState(
            mode = RecordingMode.Recording,
            startedAt = startedAt,
            points = List(points) { TrackPoint(57.7, 11.9, null, startedAt.plusSeconds(it.toLong()), 3f) },
        )
}
