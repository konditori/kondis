package app.kondis.ui.record

import android.graphics.Bitmap
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import android.view.PixelCopy
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import androidx.core.graphics.get
import androidx.core.graphics.set
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import app.kondis.recording.TrackPoint
import app.kondis.ui.components.ROUTE_COLOR
import app.kondis.ui.theme.KondisTheme
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.maplibre.android.MapLibre
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tan

/**
 * What the live map really draws, read back from the screen. It is offline, so there is only the ground, the route
 * and the marker. The route is sent as several lines, and every recorded point on the screen must be on one of them.
 *
 * The map runs on the real clock and not on a Compose test clock, as the marker glides by it.
 */
class LiveRouteMapDrawingTest {
    private val mapState = LiveMapState().apply { headingUp = false }
    private var points by mutableStateOf(emptyList<TrackPoint>())
    private var dark by mutableStateOf(false)
    private var map = Rect.Zero
    private var pixelsPerDp = 1f
    private lateinit var scenario: ActivityScenario<ComponentActivity>

    @Before
    fun openMap() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            MapLibre.getInstance(InstrumentationRegistry.getInstrumentation().targetContext)
            MapLibre.setConnected(false)
        }
        scenario = ActivityScenario.launch(ComponentActivity::class.java)
        scenario.onActivity { activity ->
            pixelsPerDp = activity.resources.displayMetrics.density
            activity.setContent {
                KondisTheme(darkTheme = dark) {
                    LiveRouteMap(
                        points = points,
                        location = points.lastOrNull(),
                        approximateLocation = null,
                        heading = null,
                        moving = true,
                        state = mapState,
                        obscuredBottom = 0.dp,
                        modifier = Modifier.fillMaxSize().onGloballyPositioned { map = it.boundsInWindow() },
                    )
                }
            }
        }
    }

    @After
    fun close() {
        scenario.close()
        MapLibre.setConnected(null)
    }

    @Test
    fun theRouteHasNoGapsWhereItsLinesMeet() {
        val north = route(4_200) { along, aside -> along to aside }

        // Short enough that nothing has settled, and long enough to reach out from under the marker.
        show(north.take(150))
        assertDrawn(ROUTE_COLOR)

        // A long recording, then fix by fix until 100 points settle and leave the recent line.
        show(north.take(4_000))
        val image = assertDrawn(ROUTE_COLOR)
        assertNoticesAGap(image)
        for (count in 4_001..4_100) {
            show(north.take(count))
            if (count == 4_061 || count == 4_070) assertDrawn(ROUTE_COLOR)
        }
        assertDrawn(ROUTE_COLOR)

        // Another style, which starts without the lines.
        scenario.onActivity { dark = true }
        assertDrawn(DARK_ROUTE_COLOR)
        show(north)
        assertDrawn(DARK_ROUTE_COLOR)

        // A new recording that ends where the last one did.
        val end = north.last()
        val east = route(300) { along, aside -> aside to along }
        val latitude = end.latitude - east.last().latitude
        val longitude = end.longitude - east.last().longitude
        show(east.map { it.copy(latitude = it.latitude + latitude, longitude = it.longitude + longitude) })
        assertDrawn(DARK_ROUTE_COLOR)
        eventually("the last recording is still drawn") { image ->
            val left = onScreen(north).filter { (_, at) -> at.second - map.center.y > 60 * pixelsPerDp }
            assertTrue(left.isNotEmpty())
            left.count { (_, at) -> image.has(DARK_ROUTE_COLOR, at) }.takeIf { it > 0 }?.let { "$it points" }
        }
    }

    /** Hands the map [recording], and lets it draw a few frames so that it sees every one. */
    private fun show(recording: List<TrackPoint>) {
        val drawn = CountDownLatch(1)
        scenario.onActivity {
            points = recording
            afterFrames(3) { drawn.countDown() }
        }
        assertTrue(drawn.await(TIMEOUT_SECONDS, TimeUnit.SECONDS))
    }

    private fun afterFrames(
        count: Int,
        action: () -> Unit,
    ) {
        if (count == 0) return action()
        Choreographer.getInstance().postFrameCallback { afterFrames(count - 1, action) }
    }

    /** Waits until the route is drawn in [color] through every recorded point on the screen. Returns the picture. */
    private fun assertDrawn(color: Int): Bitmap =
        eventually("the route of ${points.size} points has a gap") { image -> image.gap(color) }

    /** A picture like [image] with a piece of the route wiped out must not pass. */
    private fun assertNoticesAGap(image: Bitmap) {
        assertEquals(null, image.gap(ROUTE_COLOR))
        val copy = image.copy(Bitmap.Config.ARGB_8888, true)
        val (_, at) =
            onScreen(points).first { (_, at) ->
                at.second - map.center.y in
                    90 * pixelsPerDp..100 * pixelsPerDp
            }
        for (y in at.second.toInt()..(at.second + 12 * pixelsPerDp).toInt()) {
            for (x in 0 until copy.width) copy[x, y] = Color.GRAY
        }
        assertNotEquals(null, copy.gap(ROUTE_COLOR))
    }

    /** What is missing of the route, or null when it is all there. */
    private fun Bitmap.gap(color: Int): String? {
        val shown = onScreen(points)
        if (shown.size < 30) return "only ${shown.size} points are on the screen, the map is $map"
        val missing = shown.filterNot { (_, at) -> has(color, at) }
        val (index, at) = missing.firstOrNull() ?: return null
        val found = Integer.toHexString(this[at.first.roundToInt(), at.second.roundToInt()])
        return "${missing.size} of ${shown.size} points, first $index at $at where the colour is $found"
    }

    /** Whether something of [color] is within a dp of [at]. */
    private fun Bitmap.has(
        color: Int,
        at: Pair<Float, Float>,
    ): Boolean {
        val reach = pixelsPerDp.roundToInt()
        return (-reach..reach).any { dy ->
            (-reach..reach).any { dx ->
                val found = this[at.first.roundToInt() + dx, at.second.roundToInt() + dy]
                abs(Color.red(found) - Color.red(color)) < 16 &&
                    abs(Color.green(found) - Color.green(color)) < 16 &&
                    abs(Color.blue(found) - Color.blue(color)) < 16
            }
        }
    }

    /** The index and place of each of [recording] on the screen, without those the marker hides. */
    private fun onScreen(recording: List<TrackPoint>): List<Pair<Int, Pair<Float, Float>>> {
        val center = points.last()
        // The map follows with the marker in the middle and north up; the world is 512 dp wide at zoom 0.
        val world = 512 * 65_536 * pixelsPerDp
        return recording
            .mapIndexed { index, point ->
                val x = map.center.x + (point.longitude - center.longitude) / 360 * world
                val y = map.center.y + (mercator(point.latitude) - mercator(center.latitude)) * world
                index to (x.toFloat() to y.toFloat())
            }.filter { (_, at) ->
                map.deflate(48 * pixelsPerDp).contains(Offset(at.first, at.second)) &&
                    hypot(at.first - map.center.x, at.second - map.center.y) > 24 * pixelsPerDp
            }
    }

    private fun mercator(latitude: Double) = 0.5 - ln(tan(PI / 4 + Math.toRadians(latitude) / 2)) / (2 * PI)

    /** Takes pictures until [problem] finds none, and returns the one without. */
    private fun eventually(
        message: String,
        problem: (Bitmap) -> String?,
    ): Bitmap {
        val deadline = SystemClock.elapsedRealtime() + TIMEOUT_SECONDS * 1_000
        while (true) {
            val image = picture()
            val found = problem(image) ?: return image
            if (SystemClock.elapsedRealtime() > deadline) throw AssertionError("$message: $found")
        }
    }

    private fun picture(): Bitmap {
        lateinit var image: Bitmap
        val done = CountDownLatch(1)
        var result = -1
        scenario.onActivity { activity ->
            val view = activity.window.decorView
            image = createBitmap(view.width, view.height)
            PixelCopy.request(activity.window, image, {
                result = it
                done.countDown()
            }, Handler(Looper.getMainLooper()))
        }
        assertTrue(done.await(TIMEOUT_SECONDS, TimeUnit.SECONDS))
        assertEquals(PixelCopy.SUCCESS, result)
        return image
    }

    /** A winding recording with a point every 40 cm; [at] turns metres along and aside into metres north and east. */
    private fun route(
        count: Int,
        at: (along: Double, aside: Double) -> Pair<Double, Double>,
    ) = List(count) { index ->
        val (north, east) = at(index * 0.4, sin(index / 25.0) * 8 + sin(index * 2.3) * 0.3)
        TrackPoint(
            latitude = 57.7 + north / 111_195,
            longitude = 11.9 + east / 111_195 / cos(Math.toRadians(57.7)),
            altitude = null,
            recordedAt = Instant.ofEpochSecond(index.toLong()),
            accuracyMeters = 0.1f,
        )
    }

    private companion object {
        const val TIMEOUT_SECONDS = 60L
        val DARK_ROUTE_COLOR = Color.rgb(246, 130, 31)
    }
}
