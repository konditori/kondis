package app.kondis.video

import app.kondis.data.remote.AllJobStatusResponse
import app.kondis.di.AppModule
import app.kondis.model.ActivityImage
import app.kondis.model.ActivityVideoUpload
import app.kondis.takeout.ServerCapabilities
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoModelsTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `a photo from a server before videos reads as an image`() {
        val image =
            json.decodeFromString<ActivityImage>(
                """
                {"id": "image-1", "caption": null, "sortOrder": 0, "width": 1600, "height": 1200, "status": "ready",
                 "thumbnail": "/api/v1/activity-images/image-1/thumbnail",
                 "preview": "/api/v1/activity-images/image-1/preview",
                 "original": "/api/v1/activity-images/image-1/original"}
                """,
            )
        assertEquals(ActivityImage.KIND_IMAGE, image.kind)
        assertFalse(image.isVideo)
        assertNull(image.durationMs)
        assertNull(image.video)
    }

    @Test
    fun `a photo with a size this app does not know reads as before`() {
        // The app's own decoder, not one that is set up here.
        val decoder = AppModule.provideJson()
        for (medium in listOf("\"/api/v1/activity-images/image-1/medium\"", "null")) {
            val image =
                decoder.decodeFromString<ActivityImage>(
                    """
                    {"id": "image-1", "kind": "image", "status": "ready", "medium": $medium,
                     "preview": "/api/v1/activity-images/image-1/preview"}
                    """,
                )
            assertEquals("/api/v1/activity-images/image-1/preview", image.preview)
        }
    }

    @Test
    fun `a ready video carries its stream, poster and length`() {
        val video =
            json.decodeFromString<ActivityImage>(
                """
                {"id": "video-1", "kind": "video", "caption": "Finish", "sortOrder": 2, "width": 1920, "height": 1080,
                 "durationMs": 83456, "status": "ready", "progress": null, "error": null,
                 "thumbnail": "/api/v1/activity-images/video-1/thumbnail",
                 "preview": "/api/v1/activity-images/video-1/preview",
                 "original": "/api/v1/activity-images/video-1/original",
                 "video": "/api/v1/activity-images/video-1/video", "somethingNew": true}
                """,
            )
        assertTrue(video.isVideo)
        assertEquals(83_456L, video.durationMs)
        assertEquals("/api/v1/activity-images/video-1/video", video.video)
        assertEquals("/api/v1/activity-images/video-1/preview", video.preview)
    }

    @Test
    fun `an upload answer says how much the server holds`() {
        val upload =
            json.decodeFromString<ActivityVideoUpload>(
                """
                {"video": {"id": "video-1", "kind": "video", "status": "processing", "progress": 0.42,
                           "thumbnail": null, "preview": null, "original": null, "video": null},
                 "upload": {"size": 123456789, "received": 16777216, "chunkSize": 16777216}}
                """,
            )
        assertEquals("processing", upload.video.status)
        assertEquals(0.42, upload.video.progress!!, 0.0)
        assertEquals(16_777_216L, upload.upload?.received)
        assertEquals(123_456_789L, upload.upload?.size)
    }

    @Test
    fun `capabilities say whether and how large videos are taken`() {
        val video =
            json
                .decodeFromString<ServerCapabilities>(
                    """
                    {"uploads": {"video": {"enabled": true, "maxBytes": 4294967296, "chunkBytes": 16777216,
                                           "maxDurationSeconds": 1800}}}
                    """,
                ).uploads
                ?.video
        assertNotNull(video)
        assertTrue(video!!.enabled)
        assertEquals(4_294_967_296L, video.maxBytes)
        assertEquals(16_777_216L, video.chunkBytes)
        assertEquals(1800L, video.maxDurationSeconds)
        val disabled = json.decodeFromString<ServerCapabilities>("""{"uploads": {"video": {"enabled": false}}}""")
        assertFalse(disabled.uploads!!.video!!.enabled)
        // A server from before videos.
        val old = json.decodeFromString<ServerCapabilities>("""{"uploads": {"videoExtensions": [".mp4"]}}""")
        assertNull(old.uploads!!.video)
    }

    @Test
    fun `job queues from a server before videos have no video queue`() {
        val queue =
            """
            {"jobCounts": {"active": 0, "queued": 0, "deferred": 0, "ready": 0, "failed": 0, "total": 0},
             "queueStatus": {"paused": false}}
            """
        val old =
            json.decodeFromString<AllJobStatusResponse>(
                """{"activityParsing": $queue, "backgroundTask": $queue, "imageProcessing": $queue, "storage": $queue}""",
            )
        assertNull(old.videoProcessing)
        val new =
            json.decodeFromString<AllJobStatusResponse>(
                """{"activityParsing": $queue, "backgroundTask": $queue, "imageProcessing": $queue, "storage": $queue, "videoProcessing": $queue}""",
            )
        assertNotNull(new.videoProcessing)
    }
}
