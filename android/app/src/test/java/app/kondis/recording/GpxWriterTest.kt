package app.kondis.recording

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.time.Instant

class GpxWriterTest {
    @Test
    fun `writes standards-based track with timestamps and elevation`() {
        val destination = Files.createTempFile("kondis-", ".gpx").toFile()
        val start = Instant.parse("2026-08-13T06:00:00Z")
        val recording =
            RecordingState(
                mode = RecordingMode.Saving,
                startedAt = start,
                elapsedSeconds = 10,
                points =
                    listOf(
                        TrackPoint(57.7, 11.9, 14.25, start, 3f),
                        TrackPoint(57.7001, 11.9001, null, start.plusSeconds(10), 4f),
                    ),
            )

        GpxWriter().write(destination, recording, "trail_run")
        val xml = destination.readText()

        assertTrue(xml.contains("<gpx version=\"1.1\""))
        assertTrue(xml.contains("<trkpt lat=\"57.7\" lon=\"11.9\"><ele>14.25</ele>"))
        assertTrue(xml.contains("<time>2026-08-13T06:00:10Z</time>"))
        assertEquals(2, "<trkpt".toRegex().findAll(xml).count())
        destination.delete()
    }

    @Test
    fun `the file is complete, and nothing else is left beside it`() {
        val directory = Files.createTempDirectory("kondis-gpx-").toFile()
        val destination =
            File(
                directory,
                "run.gpx",
            ).apply { writeText("an earlier attempt that is much longer".repeat(50)) }
        val start = Instant.parse("2026-08-13T06:00:00.500Z")
        val points =
            listOf(
                TrackPoint(-57.7, 11.9, 14.255, start, 3f),
                TrackPoint(57.7001, -11.9001, null, start.plusSeconds(10), 4f),
                TrackPoint(57.7002, 11.9002, Double.NaN, start.plusSeconds(20), 4f),
            )

        GpxWriter().write(destination, RecordingState(startedAt = start, points = points), "run", "Me & <you>")

        assertEquals(
            """
            <?xml version="1.0" encoding="UTF-8"?>
            <gpx version="1.1" creator="Kondis Android" xmlns="http://www.topografix.com/GPX/1/1">
              <metadata><time>2026-08-13T06:00:00.500Z</time></metadata>
              <trk><name>Me &amp; &lt;you&gt;</name><type>run</type><trkseg>
                  <trkpt lat="-57.7" lon="11.9"><ele>14.26</ele><time>2026-08-13T06:00:00.500Z</time></trkpt>
                  <trkpt lat="57.7001" lon="-11.9001"><time>2026-08-13T06:00:10.500Z</time></trkpt>
                  <trkpt lat="57.7002" lon="11.9002"><time>2026-08-13T06:00:20.500Z</time></trkpt>
              </trkseg></trk>
            </gpx>

            """.trimIndent(),
            destination.readText(),
        )
        assertEquals(listOf("run.gpx"), directory.list()?.toList())
        directory.deleteRecursively()
    }

    @Test(expected = IllegalArgumentException::class)
    fun `refuses to create an empty workout`() {
        val destination = Files.createTempFile("kondis-empty-", ".gpx").toFile()
        try {
            GpxWriter().write(destination, RecordingState(), "run")
        } finally {
            destination.delete()
        }
    }
}
