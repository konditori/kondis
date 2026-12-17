package app.kondis.ui.record

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.maplibre.android.geometry.LatLng
import kotlin.math.abs

class LiveRouteMapTest {
    @Test
    fun `map turns the short way across north`() {
        assertEquals(-20f, shortestTurn(10f, -10f), 0.001f)
        assertEquals(20f, shortestTurn(350f, 10f), 0.001f)
        assertEquals(-20f, shortestTurn(10f, 350f), 0.001f)
        assertEquals(30f, shortestTurn(-170f, -140f), 0.001f)
    }

    @Test
    fun `a half turn picks one direction`() {
        assertEquals(180f, abs(shortestTurn(0f, 180f)), 0.001f)
    }

    @Test
    fun `the marker glides between fixes and stops at the newest`() {
        val from = LatLng(57.0, 14.0)
        val to = LatLng(57.001, 14.002)
        assertEquals(57.0005, glide(from, to, 0.5).latitude, 1e-9)
        assertEquals(14.001, glide(from, to, 0.5).longitude, 1e-9)
        // Late fixes never push the marker past the point it was heading for.
        assertEquals(to.latitude, glide(from, to, 1.7).latitude, 1e-9)
        assertEquals(from.latitude, glide(from, to, -0.2).latitude, 1e-9)
    }

    @Test
    fun `settling closes most of the gap in a few hundred milliseconds and never overshoots`() {
        assertTrue(settleFraction(16.0) in 0.0..0.2)
        assertTrue(settleFraction(420.0) > 0.9)
        assertTrue(settleFraction(5_000.0) <= 1.0)
    }

    @Test
    fun `heading up puts the athlete lower than north up`() {
        val headingUp = focusPadding(height = 2000f, obscured = 800f, headingUp = true)
        val northUp = focusPadding(height = 2000f, obscured = 800f, headingUp = false)
        // North up centres the athlete in the 1200 px left above the panel.
        assertEquals(800f, northUp, 0.01f)
        assertEquals(2000f - 2 * 1200f * 0.68f, headingUp, 0.01f)
        assertTrue(headingUp < northUp)
    }

    @Test
    fun `a sudden new heading turns the map no faster than a steady swing`() {
        // 90 degrees off: one 16 ms frame may turn at most 120 degrees a second.
        val step = turnToward(0f, 90f, 16.0)
        assertTrue(step > 0f && step <= 120f * 0.016f + 0.001f)
        // It turns the short way across north and lands exactly on the target.
        assertTrue(turnToward(350f, 10f, 16.0) > 350f)
        assertEquals(10f, turnToward(9.97f, 10f, 16.0), 0f)
    }
}
