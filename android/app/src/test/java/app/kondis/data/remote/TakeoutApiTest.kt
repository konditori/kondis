package app.kondis.data.remote

import app.kondis.takeout.CreateTakeoutImport
import app.kondis.takeout.TakeoutSource
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

/** Each takeout source reaches only its own imports on the server. */
class TakeoutApiTest {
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
    fun `every takeout call goes to its source's own imports`() =
        runTest {
            TakeoutSource.entries.forEach { source ->
                repeat(5) { server.enqueue(MockResponse.Builder().body(body(it)).build()) }

                api.createTakeoutImport(source.wire, CreateTakeoutImport("export.zip", 10))
                api.uploadTakeoutChunk(
                    source.wire,
                    "import-1",
                    0,
                    ByteArray(10).toRequestBody("application/octet-stream".toMediaType()),
                )
                api.takeoutImport(source.wire, "import-1")
                api.takeoutImports(source.wire)
                api.cancelTakeoutImport(source.wire, "import-1")

                val base = source.apiPath
                assertEquals("POST $base", request())
                assertEquals("PUT $base/import-1/archive?offset=0", request())
                assertEquals("GET $base/import-1", request())
                assertEquals("GET $base", request())
                assertEquals("POST $base/import-1/cancel", request())
            }
        }

    @Test
    fun `the sources have their own paths`() {
        assertEquals("/api/v1/upload/strava/imports", TakeoutSource.Strava.apiPath)
        assertEquals("/api/v1/upload/kondis/imports", TakeoutSource.Kondis.apiPath)
    }

    private fun request(): String {
        val recorded = server.takeRequest()
        return "${recorded.method} ${recorded.target}"
    }

    /** The fourth call lists imports; the rest answer with one import. */
    private fun body(index: Int): String =
        if (index == 3) {
            """{"imports":[]}"""
        } else {
            """{"importId":"import-1","status":"receiving","createdAt":"2026-12-18T10:00:00Z","updatedAt":"2026-12-18T10:00:00Z"}"""
        }
}
