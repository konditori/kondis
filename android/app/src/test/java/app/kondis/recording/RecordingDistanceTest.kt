package app.kondis.recording

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant

class RecordingDistanceTest {
    private val manager = RecordingManager(NoPersistence)

    /** Adds a point [north] metres north of the start. */
    private fun move(north: Double) =
        manager.addPoint(TrackPoint(57.7 + north / METERS_PER_DEGREE, 11.9, null, Instant.now(), 3f))

    @Test
    fun `a walk counts in full, though each step is shorter than the jitter limit`() {
        manager.start()
        for (second in 0..100) move(second * 1.2)

        assertEquals(120.0, manager.state.value.distanceMeters, 1.5)
        assertEquals(101, manager.state.value.points.size)
    }

    @Test
    fun `standing still and jumping far away add nothing`() {
        manager.start()
        repeat(100) { move(if (it % 2 == 0) 0.0 else 1.2) }
        assertEquals(0.0, manager.state.value.distanceMeters, 0.0)

        move(5_000.0)
        assertEquals(0.0, manager.state.value.distanceMeters, 0.0)
        move(5_010.0)
        assertEquals(10.0, manager.state.value.distanceMeters, 0.1)
    }

    private object NoPersistence : RecordingPersistence {
        override fun load(): RestoredRecording? = null

        override fun save(
            state: RecordingState,
            activeSince: Instant?,
            elapsedBeforeActive: Long,
        ) = Unit

        override fun clear() = Unit
    }

    private companion object {
        const val METERS_PER_DEGREE = 111_195.0
    }
}
