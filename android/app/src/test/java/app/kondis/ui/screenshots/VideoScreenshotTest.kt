package app.kondis.ui.screenshots

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import app.kondis.model.ActivityImage
import app.kondis.ui.components.ActivityImageSlide
import app.kondis.ui.components.VideoUploadTiles
import app.kondis.ui.theme.Kondis
import app.kondis.ui.theme.KondisTheme
import app.kondis.video.VideoUpload
import app.kondis.video.VideoUploadError
import app.kondis.video.VideoUploadPhase
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Renders a video's slide and thumbnail with the duration pill, and the owner's upload and processing tiles, in
 * both themes, for design review. Run with `./gradlew :app:recordRoborazziDebug --tests '*VideoScreenshotTest*'`;
 * images land in app/build/outputs/roborazzi.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-xxhdpi", application = Application::class)
class VideoScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun slideLight() = capture("video-slide-light") { Slides() }

    @Test
    fun slideDark() = capture("video-slide-dark", dark = true) { Slides() }

    @Test
    fun tilesLight() = capture("video-tiles-light") { Tiles() }

    @Test
    fun tilesDark() = capture("video-tiles-dark", dark = true) { Tiles() }

    private fun capture(
        name: String,
        dark: Boolean = false,
        content: @Composable () -> Unit,
    ) {
        compose.setContent {
            KondisTheme(darkTheme = dark) {
                Column(
                    Modifier
                        .fillMaxSize()
                        .background(Kondis.colors.page)
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) { content() }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    @Composable
    private fun Slides() {
        ActivityImageSlide(
            image = video(id = "v1", durationMs = 83_000),
            onLoadImage = { path, _ -> frame(path) },
            modifier = Modifier.fillMaxWidth().height(240.dp),
        )
        ActivityImageSlide(
            image = video(id = "v2", durationMs = 3_723_000, caption = "Last climb before the summit"),
            onLoadImage = { path, _ -> frame(path) },
            modifier = Modifier.fillMaxWidth().height(200.dp),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ActivityImageSlide(
                image = video(id = "v3", durationMs = 7_000),
                onLoadImage = { path, _ -> frame(path) },
                modifier = Modifier.size(96.dp),
                compactPill = true,
            )
            ActivityImageSlide(
                image = ActivityImage(id = "p4", preview = "p4"),
                onLoadImage = { path, _ -> frame(path) },
                modifier = Modifier.size(96.dp),
            )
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

        /** A stand-in poster frame: a landscape shaded from one colour to another. */
        fun frame(path: String): Bitmap {
            val hue = path.drop(1).toInt() * 67f
            val top = Color.HSVToColor(floatArrayOf(hue % 360, 0.45f, 0.85f))
            val bottom = Color.HSVToColor(floatArrayOf((hue + 40) % 360, 0.6f, 0.45f))
            return Bitmap.createBitmap(400, 300, Bitmap.Config.ARGB_8888).also { bitmap ->
                Canvas(bitmap).drawPaint(
                    Paint().apply { shader = LinearGradient(0f, 0f, 0f, 300f, top, bottom, Shader.TileMode.CLAMP) },
                )
            }
        }
    }
}
