package app.kondis.recording

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.time.Instant

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [28, 35])
class RecordingStoreTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val directory = File(context.filesDir, "recording")
    private val startedAt = Instant.parse("2026-12-23T06:00:00.123Z")

    @Before
    @After
    fun clean() {
        directory.deleteRecursively()
    }

    @Test
    fun `nothing to restore without a checkpoint`() {
        assertNull(store().load())
    }

    @Test
    fun `restores every field of a checkpoint`() {
        val state = recording(3).copy(mode = RecordingMode.Error, errorMessage = "No, \"GPS\"\n")
        store().saveNow(state, startedAt.plusSeconds(4), 7)

        assertEquals(RestoredRecording(state, startedAt.plusSeconds(4), 7), store().load())
    }

    @Test
    fun `later checkpoints only add the new points`() {
        val store = store()
        store.saveNow(recording(1_000))
        val before = pointsFile().readBytes()
        store.saveNow(recording(1_010))
        val after = pointsFile().readBytes()

        assertTrue(after.copyOf(before.size).contentEquals(before))
        assertEquals(10, after.drop(before.size).count { it == '\n'.code.toByte() })
        assertTrue(File(directory, "state.json").length() < 1_000)
        assertEquals(recording(1_010), store().load()?.state)
    }

    @Test
    fun `points of a checkpoint that a newer one replaced are stored with the newer one`() {
        val store = store()
        (1..200).forEach { store.save(recording(it), null, 0) }
        store.awaitWrites()

        assertEquals(recording(200), store().load()?.state)
    }

    @Test
    fun `a restored recording goes on where it was`() {
        store().saveNow(recording(5))
        val restored = store()
        assertEquals(recording(5), restored.load()?.state)
        restored.saveNow(recording(8))

        assertEquals(recording(8), store().load()?.state)
    }

    @Test
    fun `a crash at any byte of a checkpoint leaves the previous one, and the next goes on from it`() {
        val previous = recording(3)
        store().saveNow(previous)
        val state = File(directory, "state.json").readBytes()
        val points = pointsFile()
        val stored = points.readBytes()
        store().apply { load() }.saveNow(recording(5))
        val next = points.readBytes()

        for (written in stored.size..next.size) {
            File(directory, "state.json").writeBytes(state)
            points.writeBytes(next.copyOf(written))
            val restored = store()
            assertEquals(previous, restored.load()?.state)

            restored.saveNow(recording(6))
            assertEquals(recording(6), store().load()?.state)
        }
    }

    @Test
    fun `keeps the complete points of a file that lost its end`() {
        store().saveNow(recording(5))
        val points = pointsFile()
        points.writeBytes(points.readBytes().dropLast(10).toByteArray())
        val restored = store()

        assertEquals(recording(4).points, restored.load()?.state?.points)
        restored.saveNow(recording(6))
        assertEquals(recording(6), store().load()?.state)
    }

    @Test
    fun `skips a damaged point and keeps the ones after it`() {
        store().saveNow(recording(5))
        val lines = pointsFile().readLines().toMutableList()
        lines[2] = "#".repeat(lines[2].length)
        pointsFile().writeText(lines.joinToString("") { "$it\n" })
        val restored = store()

        val points = recording(5).points.filterIndexed { index, _ -> index != 2 }
        assertEquals(points, restored.load()?.state?.points)
        val longer = recording(5).copy(points = points + point(5))
        restored.saveNow(longer)
        assertEquals(longer, store().load()?.state)
    }

    @Test
    fun `clearing leaves nothing, and a new recording starts with its own points`() {
        val store = store()
        store.saveNow(recording(5))
        store.clear()
        store.awaitWrites()
        assertNull(store().load())
        assertEquals(emptyList<String>(), directory.list().orEmpty().toList())

        val next = RecordingState(RecordingMode.Recording, startedAt.plusSeconds(60), points = listOf(point(70)))
        store.saveNow(next)
        assertEquals(next, store().load()?.state)
    }

    @Test
    fun `a recording that begins over an old checkpoint does not touch its points before it is stored`() {
        store().saveNow(recording(5))
        val old = pointsFile().readBytes()
        // Without load, as if the old checkpoint could not be read.
        val next = RecordingState(RecordingMode.Recording, startedAt.plusSeconds(60), points = listOf(point(70)))
        store().saveNow(next)

        assertTrue(File(directory, "points-${startedAt.toEpochMilli()}.csv").readBytes().contentEquals(old))
        assertEquals(next, store().load()?.state)
    }

    @Test
    fun `a recording in progress survives the update from the version with one file`() {
        directory.mkdirs()
        val legacy = File(directory, "active.json")
        // Written by the released app, whose JSON leaves out null fields.
        legacy.writeText(
            """{"mode":"Recording","startedAt":"2026-12-23T06:00:00.123Z","elapsedSeconds":12,""" +
                """"distanceMeters":31.5,"points":[""" +
                """{"latitude":57.7,"longitude":11.9,"altitude":14.25,"recordedAt":"2026-12-23T06:00:01Z",""" +
                """"accuracyMeters":3.5},{"latitude":57.70001,"longitude":11.90001,""" +
                """"recordedAt":"2026-12-23T06:00:02.500Z","accuracyMeters":4.0}],""" +
                """"activeSince":"2026-12-23T06:00:00.123Z","elapsedBeforeActive":0}""",
        )
        val points =
            listOf(
                TrackPoint(57.7, 11.9, 14.25, Instant.parse("2026-12-23T06:00:01Z"), 3.5f),
                TrackPoint(57.70001, 11.90001, null, Instant.parse("2026-12-23T06:00:02.500Z"), 4f),
            )
        val state = RecordingState(RecordingMode.Recording, startedAt, 12, 31.5, points)

        val updated = store()
        assertEquals(RestoredRecording(state, startedAt, 0), updated.load())
        // Until the next checkpoint the old file is all there is.
        assertTrue(legacy.exists())
        assertEquals(state, store().load()?.state)

        val longer = state.copy(points = points + point(3))
        updated.saveNow(longer)
        assertFalse(legacy.exists())
        assertEquals(longer, store().load()?.state)
    }

    private fun store() =
        RecordingStore(
            context,
            Json {
                ignoreUnknownKeys = true
                explicitNulls = false
                encodeDefaults =
                    true
            },
        )

    private fun RecordingStore.saveNow(
        state: RecordingState,
        activeSince: Instant? = null,
        elapsedBeforeActive: Long = 0,
    ) {
        save(state, activeSince, elapsedBeforeActive)
        awaitWrites()
    }

    private fun pointsFile() = directory.listFiles { file -> file.name.startsWith("points-") }!!.single()

    private fun recording(points: Int) =
        RecordingState(
            mode = RecordingMode.Recording,
            startedAt = startedAt,
            elapsedSeconds = points.toLong(),
            distanceMeters = points * 3.3,
            points = List(points, ::point),
        )

    private fun point(second: Int) =
        TrackPoint(
            latitude = -57.7 + second * 0.0000312,
            longitude = 11.9 - second * 1e-7,
            altitude = (second * 1.1).takeIf { second % 3 != 0 },
            recordedAt = startedAt.plusSeconds(second.toLong()),
            accuracyMeters = 3.3f + second,
        )
}
