package app.kondis.ui.screenshots

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import app.kondis.model.ActivityImage
import app.kondis.ui.components.ActivityImageSlide
import app.kondis.ui.components.VideoPillOverlay
import app.kondis.ui.components.VideoUploadTiles
import app.kondis.video.VideoUpload
import app.kondis.video.VideoUploadError
import app.kondis.video.VideoUploadPhase
import org.junit.Test
import org.robolectric.annotation.Config

/**
 * Renders a video's slide and thumbnail with the duration pill, and the owner's upload and processing tiles, in
 * both themes, for design review. Run with `./gradlew :app:recordRoborazziDebug --tests '*VideoScreenshotTest*'`;
 * images land in app/build/outputs/roborazzi.
 */
@Config(qualifiers = "w412dp-h915dp-xxhdpi")
class VideoScreenshotTest : ScreenshotTest() {
    @Test
    fun slideLight() = capture("video-slide-light", padding = 20.dp) { Slides() }

    @Test
    fun tilesLight() = capture("video-tiles-light", padding = 20.dp) { Tiles() }

    @Composable
    private fun Slides() {
        val corners = RoundedCornerShape(12.dp)
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            ActivityImageSlide(
                image = video(id = "v1", durationMs = 83_000),
                onLoadImage = { path, _ -> photo(path) },
                modifier = Modifier.fillMaxWidth().height(240.dp).clip(corners),
            )
            ActivityImageSlide(
                image = video(id = "v2", durationMs = 3_723_000, caption = "Last climb before the summit"),
                onLoadImage = { path, _ -> photo(path) },
                modifier = Modifier.fillMaxWidth().height(200.dp).clip(corners),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(Modifier.size(96.dp).clip(corners)) {
                    val image = video(id = "v3", durationMs = 7_000)
                    ActivityImageSlide(
                        image = image,
                        onLoadImage = { path, _ -> photo(path) },
                        modifier = Modifier.fillMaxSize(),
                        showVideoPill = false,
                    )
                    VideoPillOverlay(image, Modifier.align(Alignment.BottomStart), compact = true)
                }
                ActivityImageSlide(
                    image = ActivityImage(id = "p4", preview = "p4"),
                    onLoadImage = { path, _ -> photo(path) },
                    modifier = Modifier.size(96.dp).clip(corners),
                )
            }
        }
    }

    @Composable
    private fun Tiles() =
        VideoUploadTiles(
            uploads =
                listOf(
                    VideoUpload("a", "activity", phase = VideoUploadPhase.Uploading, fraction = 0.42f),
                    VideoUpload("b", "activity", phase = VideoUploadPhase.Processing, fraction = 0.68f),
                    VideoUpload("c", "activity", phase = VideoUploadPhase.Processing, fraction = null),
                    VideoUpload(
                        "d",
                        "activity",
                        phase = VideoUploadPhase.Failed,
                        fraction = null,
                        error = VideoUploadError.ProcessingFailed("The video is longer than 30 minutes."),
                    ),
                    VideoUpload(
                        "e",
                        "activity",
                        phase = VideoUploadPhase.Failed,
                        fraction = null,
                        error = VideoUploadError.TooLarge(4_294_967_296),
                    ),
                ),
            onRemove = {},
        )

    private companion object {
        fun video(
            id: String,
            durationMs: Long,
            caption: String? = null,
        ) = ActivityImage(
            id = id,
            kind = ActivityImage.KIND_VIDEO,
            caption = caption,
            width = 1920,
            height = 1080,
            durationMs = durationMs,
            preview = id,
            thumbnail = id,
            video = "/api/v1/activity-images/$id/video",
        )
    }
}
