package app.kondis.recording

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant

class CourseAndPaceTest {
    private val start = Instant.parse("2026-08-13T06:00:00Z")

    // About 1.1 m per 0.00001 degrees of latitude.
    private fun point(
        latitude: Double,
        longitude: Double,
        second: Long,
        bearing: Float? = null,
    ) = TrackPoint(latitude, longitude, null, start.plusSeconds(second), 3f, bearing)

    @Test
    fun `heading east along a parallel is about 90 degrees`() {
        val points = listOf(point(57.7, 11.9, 0), point(57.7, 11.9002, 4))

        assertEquals(90f, courseBearing(points)!!, 0.5f)
    }

    @Test
    fun `heading ignores points closer than the minimum distance`() {
        val points =
            listOf(
                point(57.7, 11.9, 0),
                // 20 m north, then a 2 m sideways wobble that should not decide the heading.
                point(57.70018, 11.9, 6),
                point(57.70018, 11.90003, 7),
            )

        assertEquals(6f, courseBearing(points)!!, 3f)
    }

    @Test
    fun `gps course wins over the computed line`() {
        val points = listOf(point(57.7, 11.9, 0), point(57.7, 11.9002, 4, bearing = 181f))

        assertEquals(181f, courseBearing(points)!!, 0f)
    }

    @Test
    fun `no heading until the athlete has moved`() {
        assertNull(courseBearing(listOf(point(57.7, 11.9, 0), point(57.70001, 11.9, 1))))
        assertNull(courseBearing(emptyList()))
    }

    @Test
    fun `pace averages the last window instead of one segment`() {
        // 20 s at a steady 3 m/s, except one noisy fix that jumps ahead.
        val points =
            (0..20).map { second ->
                val metres = second * 3.0 + if (second == 19) 6.0 else 0.0
                point(57.7 + metres / 111_195.0, 11.9, second.toLong())
            }
        val state = RecordingState(mode = RecordingMode.Recording, points = points)

        val speed = state.recentSpeedMetersPerSecond(windowSeconds = 15, now = start.plusSeconds(20))!!

        assertEquals(3.0, speed, 0.05)
    }

    @Test
    fun `pace is unknown once fixes stop arriving`() {
        val points = listOf(point(57.7, 11.9, 0), point(57.70003, 11.9, 1))
        val state = RecordingState(mode = RecordingMode.Recording, points = points)

        assertNull(state.recentSpeedMetersPerSecond(windowSeconds = 15, now = start.plusSeconds(60)))
    }
}
