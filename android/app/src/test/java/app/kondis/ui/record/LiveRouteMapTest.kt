package app.kondis.ui.record

import org.junit.Assert.assertEquals
import org.junit.Test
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
}
