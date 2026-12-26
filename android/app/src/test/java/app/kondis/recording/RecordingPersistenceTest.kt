package app.kondis.recording

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Instant

class RecordingPersistenceTest {
    private val store = InMemoryRecordingPersistence()

    @Before
    fun clearBefore() = store.clear()

    @After
    fun clearAfter() = store.clear()

    @Test
    fun `active recording survives manager recreation`() {
        val first = RecordingManager(store)
        assertTrue(first.start())
        first.addPoint(
            TrackPoint(
                latitude = 57.7,
                longitude = 11.9,
                altitude = null,
                recordedAt = Instant.now(),
                accuracyMeters = 3f,
            ),
        )
        first.pause()

        val restored = RecordingManager(store).state.value

        assertEquals(RecordingMode.Paused, restored.mode)
        assertEquals(1, restored.points.size)
        assertEquals(57.7, restored.points.single().latitude, 0.0)
    }

    @Test
    fun `the sport and the live session survive manager recreation`() {
        val first = RecordingManager(store)
        first.start("ride")

        val restored = RecordingManager(store).state.value

        assertEquals("ride", restored.sport)
        assertEquals(first.state.value.liveSessionId!!, restored.liveSessionId)
    }

    @Test
    fun `the time the app was not running does not count`() {
        val died = Instant.now().minusSeconds(3 * 3_600)
        val state = RecordingState(RecordingMode.Recording, startedAt = died.minusSeconds(600), elapsedSeconds = 600)
        store.save(state, activeSince = state.startedAt, elapsedBeforeActive = 0)

        val manager = RecordingManager(store)
        manager.pause()

        assertTrue(manager.state.value.elapsedSeconds in 600L..605L)
    }

    @Test
    fun `a failed save keeps the recording in its review, to save again`() {
        val manager = recordingWithAPoint()
        manager.beginSaving()

        manager.fail("Disk full")

        for (state in listOf(manager.state.value, RecordingManager(store).state.value)) {
            assertEquals(RecordingMode.Saving, state.mode)
            assertEquals("Disk full", state.errorMessage)
            assertEquals(1, state.points.size)
        }
    }

    @Test
    fun `losing location pauses a recording with points, and resuming clears the message`() {
        val manager = recordingWithAPoint()

        manager.fail("No location")

        assertEquals(RecordingMode.Paused, manager.state.value.mode)
        assertEquals("No location", manager.state.value.errorMessage)
        manager.resume()
        assertEquals(RecordingMode.Recording, manager.state.value.mode)
        assertNull(manager.state.value.errorMessage)
        manager.fail("No location")
        assertNull(manager.beginSaving()!!.errorMessage)
    }

    @Test
    fun `a failure before the first point is an error to dismiss`() {
        val manager = RecordingManager(store)
        manager.start()

        manager.fail("No location")

        assertEquals(RecordingMode.Error, manager.state.value.mode)
        assertEquals(RecordingMode.Error, RecordingManager(store).state.value.mode)
    }

    @Test
    fun `a failure after the save leaves the recording saved`() {
        val manager = recordingWithAPoint()
        manager.beginSaving()
        manager.saved()

        manager.fail("Closed")

        assertEquals(RecordingMode.Saved, manager.state.value.mode)
        assertNull(store.load())
    }

    @Test
    fun `a recording an earlier version ended with an error opens in its review`() {
        val state = recordingWithAPoint().state.value.copy(mode = RecordingMode.Error, errorMessage = "Disk full")
        store.save(state, activeSince = null, elapsedBeforeActive = 0)

        assertEquals(state.copy(mode = RecordingMode.Saving), RecordingManager(store).state.value)
    }

    private fun recordingWithAPoint() =
        RecordingManager(store).apply {
            start()
            addPoint(TrackPoint(57.7, 11.9, null, Instant.now(), 3f))
        }
}

class RecordingCheckpointTest {
    @Test
    fun `points are checkpointed every few seconds, not on every fix`() {
        val store = CountingPersistence()
        val manager = RecordingManager(store)
        manager.start()
        val savesAfterStart = store.saves
        repeat(5) { second ->
            manager.addPoint(
                TrackPoint(57.7 + second * 0.00003, 11.9, null, Instant.now(), 3f),
            )
        }

        // Starting just wrote a checkpoint, so fixes inside the interval add none.
        assertEquals(savesAfterStart, store.saves)
        manager.pause()
        assertEquals(
            5,
            store.last!!
                .state.points.size,
        )
    }
}

private class CountingPersistence : RecordingPersistence {
    var saves = 0
    var last: RestoredRecording? = null

    override fun load(): RestoredRecording? = null

    override fun save(
        state: RecordingState,
        activeSince: java.time.Instant?,
        elapsedBeforeActive: Long,
    ) {
        saves++
        last = RestoredRecording(state, activeSince, elapsedBeforeActive)
    }

    override fun clear() = Unit
}

private class InMemoryRecordingPersistence : RecordingPersistence {
    private var stored: RestoredRecording? = null

    override fun load(): RestoredRecording? = stored

    override fun save(
        state: RecordingState,
        activeSince: java.time.Instant?,
        elapsedBeforeActive: Long,
    ) {
        stored = RestoredRecording(state, activeSince, elapsedBeforeActive)
    }

    override fun clear() {
        stored = null
    }
}
