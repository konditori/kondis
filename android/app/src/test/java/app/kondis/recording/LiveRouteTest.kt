package app.kondis.recording

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.util.Random
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

class LiveRouteTest {
    @Test
    fun `a short route is drawn as recorded`() {
        val points = windingRoute(160)
        val route = LiveRoute()
        for (count in 0..160) {
            assertFalse(route.update(points.take(count)))
            assertEquals(0, route.recentStart)
        }
        assertTrue(route.settled.isEmpty())
    }

    @Test
    fun `a long route stays close to the points with far fewer`() {
        val points = windingRoute(12_000)
        val route = LiveRoute()
        var before = emptyList<TrackPoint>()
        for (count in 1..points.size) {
            val changed = route.update(points.subList(0, count))
            assertTrue(count - route.recentStart <= 170)
            // What has settled stays, and the map is told of more.
            assertEquals(changed, route.settled.size > before.size)
            if (!changed) continue
            assertEquals(before, route.settled.take(before.size))
            before = route.settled.toList()
            // Everything is in one of the lines, and they meet.
            assertTrue(points.indexOf(before.last()) >= route.recentStart)
        }

        val line = route.settled
        assertTrue(line.size < points.size / 2)
        assertEquals(points.first(), line.first())
        for (point in points.take(points.indexOf(line.last()) + 1)) {
            assertTrue(distanceToLine(point, line) < LiveRoute.TOLERANCE_METERS + 0.01)
        }
    }

    @Test
    fun `the recent part still covers points that just settled`() {
        val points = windingRoute(400)
        val route = LiveRoute()
        assertFalse(route.update(points.take(160)))
        assertTrue(route.update(points.take(161)))
        assertEquals(0, route.recentStart)
        route.update(points.take(169))
        assertEquals(0, route.recentStart)
        route.update(points.take(170))
        assertEquals(100, route.recentStart)
        // Many fixes at once, as when the map was hidden: they stay in the recent part until the next one.
        assertTrue(route.update(points.take(395)))
        assertEquals(100, route.recentStart)
        assertFalse(route.update(points.take(396)))
        assertEquals(300, route.recentStart)
    }

    @Test
    fun `a restored route equals one that grew`() {
        for (count in listOf(161, 1_234, 9_999)) {
            val points = windingRoute(count)
            val grown = LiveRoute()
            for (size in 0..count) grown.update(points.subList(0, size))
            val restored = LiveRoute()
            restored.update(points)
            assertEquals(grown.settled, restored.settled)
            // Nothing is on the map yet, so there is nothing to overlap.
            assertEquals(restored.settled.last(), points[restored.recentStart])
        }
    }

    @Test
    fun `a new recording starts a new route`() {
        val route = LiveRoute()
        route.update(windingRoute(500))
        // Also when the empty recording in between was never drawn, and the new one is as long.
        val other = windingRoute(500, latitude = 40.0)
        assertTrue(route.update(other))
        assertEquals(other.first(), route.settled.first())
        assertTrue(route.update(emptyList()))
        assertTrue(route.settled.isEmpty())
        assertEquals(0, route.recentStart)
        assertFalse(route.update(windingRoute(2)))
    }

    @Test
    fun `simplifying keeps corners, ends and loops`() {
        val corner = listOf(0.0 to 0.0, 0.0 to 0.001, 0.0 to 0.002, 0.001 to 0.002, 0.002 to 0.002).map(::point)
        assertEquals(listOf(corner[0], corner[2], corner[4]), simplifiedLine(corner, 1.0))
        // Ends where it starts, so every point is measured from one place.
        val loop = corner.take(3) + corner[0]
        assertEquals(listOf(corner[0], corner[2], corner[0]), simplifiedLine(loop, 1.0))
        assertEquals(listOf(corner[0]), simplifiedLine(corner.take(1), 1.0))
        assertEquals(2, simplifiedLine(List(9) { corner[0] }, 1.0).size)
        // Across the date line.
        val pacific = listOf(0.0 to 179.999, 0.0 to 180.0, 0.0 to -179.999).map(::point)
        assertEquals(listOf(pacific[0], pacific[2]), simplifiedLine(pacific, 1.0))
    }

    @Test
    fun `a gap without gps stays one straight stretch`() {
        val route = LiveRoute()
        route.update(windingRoute(130) + windingRoute(400, latitude = 57.75))
        val steps = route.settled.zipWithNext(::distanceMeters)
        assertEquals(1, steps.count { it > 500 })
    }

    private fun point(at: Pair<Double, Double>) = TrackPoint(at.first, at.second, null, Instant.EPOCH, 3f)

    /** How far [point] is from the nearest part of [line], in metres. */
    private fun distanceToLine(
        point: TrackPoint,
        line: List<TrackPoint>,
    ): Double {
        val scale = 111_195 * cos(Math.toRadians(point.latitude))
        return line.zipWithNext().minOf { (start, end) ->
            val x = (start.longitude - point.longitude) * scale
            val y = (start.latitude - point.latitude) * 111_195
            val dx = (end.longitude - start.longitude) * scale
            val dy = (end.latitude - start.latitude) * 111_195
            val length = dx * dx + dy * dy
            val along = if (length > 0) (-(x * dx + y * dy) / length).coerceIn(0.0, 1.0) else 0.0
            hypot(x + along * dx, y + along * dy)
        }
    }
}

/** A winding route with a metre or two of GPS noise, about three metres a second. */
internal fun windingRoute(
    count: Int,
    latitude: Double = 57.7,
): List<TrackPoint> {
    val random = Random(7)

    fun noise() = (random.nextDouble() - 0.5) * 3 / 111_195
    var y = latitude
    var x = 11.9
    return List(count) { index ->
        val course = sin(index / 40.0) * 2 + index / 900.0
        y += cos(course) * 3 / 111_195
        x += sin(course) * 3 / 111_195 / cos(Math.toRadians(latitude))
        TrackPoint(y + noise(), x + noise(), null, Instant.ofEpochSecond(index.toLong()), 3f)
    }
}
