package app.kondis.data.remote

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.MediaType.Companion.toMediaType
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

/** The profile log draws no maps, so no page of it asks for the route tracks. */
class PersonActivitiesTest {
    private val json = Json { ignoreUnknownKeys = true }
    private lateinit var server: MockWebServer
    private lateinit var api: KondisApi

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        // The same Retrofit setup as KondisApiFactory, without its session headers.
        api =
            Retrofit
                .Builder()
                .baseUrl(server.url("/api/v1/"))
                .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
                .build()
                .create(KondisApi::class.java)
    }

    @After
    fun tearDown() {
        server.close()
    }

    @Test
    fun `every page of a person's log is asked for without tracks`() =
        runTest {
            repeat(2) {
                server.enqueue(MockResponse.Builder().body("""{"activities":[],"nextCursor":"c1","total":0}""").build())
            }

            val first = api.personActivities("u1")
            api.personActivities("u1", first.nextCursor)

            assertEquals("/api/v1/people/u1/activities?limit=50&track=none", server.takeRequest().target)
            assertEquals("/api/v1/people/u1/activities?cursor=c1&limit=50&track=none", server.takeRequest().target)
        }
}
