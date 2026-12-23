package app.kondis.ui.components

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import app.kondis.model.Track
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-xhdpi", application = Application::class)
class StaticRoutePreviewTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val requests = CopyOnWriteArrayList<String>()

    @Volatile
    private var down = false
    private val osm = StaticOsmRenderer.tileServer
    private val server = MockWebServer()
    private var track by mutableStateOf<Track?>(route(0.0))

    @Before
    fun setUp() {
        val tile =
            Buffer()
                .also {
                    createBitmap(
                        256,
                        256,
                    ).apply { eraseColor(TILE) }.compress(Bitmap.CompressFormat.PNG, 100, it.outputStream())
                }.readByteString()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    requests += request.url.encodedPath
                    if (down) return MockResponse.Builder().code(503).build()
                    return MockResponse.Builder().body(Buffer().write(tile)).build()
                }
            }
        server.start()
        StaticOsmRenderer.tileServer = server.url("/").toString().trimEnd('/')
        StaticOsmRenderer.forget()
        compose.setContent {
            track?.let { StaticRoutePreview(it, Modifier.size(300.dp, 200.dp).testTag("map")) }
        }
    }

    @After
    fun tearDown() {
        StaticOsmRenderer.tileServer = osm
        StaticOsmRenderer.forget()
        server.close()
    }

    /** The colour of the map's corner, which no route reaches. */
    private fun corner(): Int {
        val view = compose.activity.window.decorView
        val screen = createBitmap(view.width, view.height)
        compose.runOnUiThread { view.draw(Canvas(screen)) }
        val bounds = compose.onNodeWithTag("map").fetchSemanticsNode().boundsInWindow
        return screen.getPixel(bounds.left.toInt() + 4, bounds.top.toInt() + 4)
    }

    private fun awaitRender() {
        compose.waitUntil(10_000) { requests.isNotEmpty() && corner() == TILE }
        compose.onNodeWithContentDescription("Activity route map").assertIsDisplayed()
    }

    private fun show(next: Track?) {
        track = next
        compose.waitForIdle()
    }

    /** Takes the map off the screen and puts [next] there, drawing exactly one frame of it. */
    private fun scrollBackTo(next: Track) {
        show(null)
        requests.clear()
        compose.mainClock.autoAdvance = false
        show(next)
        compose.mainClock.advanceTimeByFrame()
    }

    @Test
    fun `a map seen before is drawn in its first frame, without loading anything`() {
        awaitRender()
        assertEquals("Each tile is loaded once", requests.distinct(), requests)
        // Equal, but read from the cache again.
        scrollBackTo(route(0.0))
        assertEquals(TILE, corner())
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        assertEquals(emptyList<String>(), requests)
    }

    @Test
    fun `a cropped route is drawn anew`() {
        awaitRender()
        requests.clear()
        show(Track("LineString", route(0.0).coordinates.dropLast(80)))
        awaitRender()
        assertTrue(requests.isNotEmpty())
    }

    @Test
    fun `a map that misses tiles is not kept`() {
        awaitRender()
        down = true
        requests.clear()
        show(route(20.0))
        compose.waitUntil(10_000) { requests.isNotEmpty() && corner() != TILE }
        down = false
        scrollBackTo(route(20.0))
        compose.mainClock.autoAdvance = true
        awaitRender()
    }

    private companion object {
        val TILE = Color.rgb(10, 120, 60)

        fun route(east: Double) =
            Track("LineString", List(100) { listOf(11.9 + east + it * 0.0005, 57.7 + it * 0.0002) })
    }
}
