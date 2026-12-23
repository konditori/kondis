package app.kondis.data

import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.data.remote.KondisApi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.MediaType.Companion.toMediaType
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

@OptIn(ExperimentalCoroutinesApi::class)
class WorkoutUploadTest {
    @get:Rule
    val folder = TemporaryFolder()

    private lateinit var server: MockWebServer
    private lateinit var api: KondisApi
    private lateinit var workout: QueuedWorkoutEntity

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val json = Json { ignoreUnknownKeys = true }
        api =
            Retrofit
                .Builder()
                .baseUrl(server.url("/api/v1/"))
                .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
                .build()
                .create(KondisApi::class.java)
        val gpx = folder.newFile("kondis-1.gpx").apply { writeText("<gpx/>") }
        workout = QueuedWorkoutEntity("account", "local-1", gpx.path, "Lunch run", "2026-12-23T11:00:00Z")
    }

    @After
    fun tearDown() = server.close()

    @Test
    fun `sends the file under the workout's local id`() =
        runTest {
            answer("""{"byteSize":6,"queued":true}""")

            api.uploadWorkout(workout)

            val request = server.takeRequest()
            assertEquals("/api/v1/upload/activity", request.url.encodedPath)
            val body = request.body!!.utf8()
            assertTrue(body, body.contains(Regex("name=\"externalId\"\\s+(Content-Length: 7\\s+)?local-1\\s")))
            assertTrue(body, body.contains("name=\"file\"; filename=\"kondis-1.gpx\""))
        }

    @Test
    fun `asks for the upload until the server has read it`() =
        runTest {
            answer(upload("queued"))
            answer(upload("processing"))
            answer(upload("parsed", activityId = "activity-1"))

            assertEquals(UploadOutcome.Stored("activity-1"), api.awaitWorkout(workout))
            assertEquals(List(3) { "GET /api/v1/uploads?externalId=local-1" }, requests())
            assertEquals(1_500, currentTime)
        }

    @Test
    fun `gives up for now after twenty seconds and seven requests`() =
        runTest {
            repeat(7) { answer(upload("queued")) }

            assertEquals(UploadOutcome.Waiting, api.awaitWorkout(workout))
            assertEquals(7, server.requestCount)
            assertEquals(20_000, currentTime)
        }

    @Test
    fun `a duplicate leads to the activity that had the file already`() =
        runTest {
            answer(upload("duplicate", activityId = "activity-1"))

            assertEquals(UploadOutcome.Stored("activity-1"), api.awaitWorkout(workout))
        }

    @Test
    fun `a file the server cannot read is reported with the reason`() =
        runTest {
            answer("""{"uploads":[{"status":"failed","error":"no points found","activityId":null}]}""")

            assertEquals(UploadOutcome.Failed("no points found"), api.awaitWorkout(workout))
        }

    @Test
    fun `a file sent without an id is sent again with one`() =
        runTest {
            answer("""{"uploads":[]}""")
            answer("""{"byteSize":6,"queued":true}""")
            answer(upload("duplicate", activityId = "activity-1"))

            assertEquals(UploadOutcome.Stored("activity-1"), api.awaitWorkout(workout))
            assertEquals(
                listOf(
                    "GET /api/v1/uploads?externalId=local-1",
                    "POST /api/v1/upload/activity",
                    "GET /api/v1/uploads?externalId=local-1",
                ),
                requests(),
            )
        }

    @Test
    fun `an older server is searched for an activity with the same start and title`() =
        runTest {
            server.enqueue(MockResponse(code = 404))
            answer(
                """{"total":4,"nextCursor":null,"activities":[""" +
                    listOf(
                        activity("other-title", "Evening run", "2026-12-23T11:00:00Z"),
                        activity("other-time", "Lunch run", "2026-12-23T11:02:01Z"),
                        activity("near", null, "2026-12-23T11:01:00Z"),
                        activity("nearest", "Lunch run", "2026-12-23T10:59:58Z"),
                    ).joinToString() + "]}",
            )

            assertEquals(UploadOutcome.Stored("nearest"), api.awaitWorkout(workout))
            assertEquals(
                listOf("GET /api/v1/uploads?externalId=local-1", "GET /api/v1/activities?limit=50"),
                requests(),
            )
        }

    private fun answer(body: String) = server.enqueue(MockResponse(body = body))

    private fun requests() = List(server.requestCount) { server.takeRequest().let { "${it.method} ${it.target}" } }

    private fun upload(
        status: String,
        activityId: String? = null,
    ) = """{"uploads":[{"uploadId":"u","status":"$status","error":null,""" +
        """"activityId":${activityId?.let { "\"$it\"" }},"externalId":"local-1"}]}"""

    private fun activity(
        id: String,
        name: String?,
        startedAt: String,
    ) = """{"id":"$id","sport":"run","name":${name?.let { "\"$it\"" }},"description":null,""" +
        """"excludeFromRankings":false,"startedAt":"$startedAt","timezoneOffsetMinutes":0,"metrics":{""" +
        """"elapsedTime":60.0,"movingTime":60.0,"distance":1000.0,"elevationGain":null,"elevationLoss":null,""" +
        """"avgSpeed":16.6,"maxSpeed":null,"avgHr":null,"maxHr":null,"avgCadence":null,"maxCadence":null,""" +
        """"avgPower":null,"maxPower":null,"normalizedPower":null,"calories":null},""" +
        """"createdAt":"$startedAt","updatedAt":"$startedAt","track":null}"""
}
