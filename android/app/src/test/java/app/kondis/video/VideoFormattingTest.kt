package app.kondis.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoFormattingTest {
    @Test
    fun `durations under an hour read as minutes and seconds`() {
        assertEquals("0:00", formatVideoDuration(0))
        assertEquals("0:05", formatVideoDuration(5_000))
        assertEquals("1:23", formatVideoDuration(83_000))
        assertEquals("10:00", formatVideoDuration(600_000))
        assertEquals("59:59", formatVideoDuration(3_599_000))
    }

    @Test
    fun `durations from an hour on read as hours, minutes and seconds`() {
        assertEquals("1:00:00", formatVideoDuration(3_600_000))
        assertEquals("1:02:03", formatVideoDuration(3_723_000))
        assertEquals("12:00:09", formatVideoDuration(43_209_000))
    }

    @Test
    fun `durations round to the nearest second, and a short clip still shows one`() {
        assertEquals("0:01", formatVideoDuration(120))
        assertEquals("0:01", formatVideoDuration(1_499))
        assertEquals("0:02", formatVideoDuration(1_500))
        assertEquals("1:00", formatVideoDuration(59_600))
        assertEquals("0:00", formatVideoDuration(-40))
    }

    @Test
    fun `file names keep a video extension the server takes`() {
        assertEquals("run.mp4", videoFilename("run.mp4", "video/mp4"))
        assertEquals("Run.MOV", videoFilename("Run.MOV", null))
        assertEquals("clip.webm", videoFilename("clip.webm", "video/webm"))
    }

    @Test
    fun `file names without a video extension take the media type's`() {
        assertEquals("1000012345.mp4", videoFilename("1000012345", "video/mp4"))
        assertEquals("clip.mov", videoFilename("clip.bin", "video/quicktime"))
        assertEquals("video.mp4", videoFilename("  ", "video/mp4"))
        assertNull(videoFilename("clip", null))
        assertNull(videoFilename("clip.3gp", "video/3gpp"))
    }

    @Test
    fun `only video media types count as videos`() {
        assertTrue(isVideoType("video/mp4"))
        assertTrue(isVideoType("Video/QuickTime"))
        assertFalse(isVideoType("image/jpeg"))
        assertFalse(isVideoType(null))
    }

    @Test
    fun `short readable server errors are shown, tool output is not`() {
        assertEquals(
            "The video is longer than 30 minutes.",
            displayableVideoError(" The video is longer than 30 minutes. "),
        )
        assertNull(displayableVideoError(null))
        assertNull(displayableVideoError(""))
        assertNull(displayableVideoError("ffmpeg exited with code 1"))
        assertNull(displayableVideoError("Error: spawn failed\n    at ChildProcess"))
        assertNull(displayableVideoError("x".repeat(121)))
    }
}
