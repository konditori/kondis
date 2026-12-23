package app.kondis.ui.screenshots

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import app.kondis.model.ActivityImage
import app.kondis.ui.detail.EditorPhotos
import app.kondis.ui.detail.PhotoOrderList
import app.kondis.ui.theme.Kondis
import app.kondis.ui.theme.KondisTheme
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Renders the activity editor's photos section and the list that removes and reorders them, in both themes, for
 * design review. Run with `./gradlew :app:recordRoborazziDebug --tests '*PhotoEditorScreenshotTest*'`; images
 * land in app/build/outputs/roborazzi.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-xxhdpi", application = Application::class)
class PhotoEditorScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun sectionLight() = capture("photo-section-light", padded = true) { Section(photos(4)) }

    @Test
    fun sectionAllRemovedDark() =
        capture("photo-section-removed-dark", dark = true, padded = true) { Section(emptyList()) }

    @Test
    fun listLight() = capture("photo-list-light") { List(photos(3)) }

    @Test
    fun listDark() = capture("photo-list-dark", dark = true) { List(photos(5)) }

    private fun capture(
        name: String,
        dark: Boolean = false,
        padded: Boolean = false,
        content: @Composable () -> Unit,
    ) {
        compose.setContent {
            KondisTheme(darkTheme = dark) {
                Column(
                    Modifier
                        .fillMaxSize()
                        .background(Kondis.colors.page)
                        .padding(if (padded) 20.dp else 0.dp),
                ) { content() }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    @Composable
    private fun Section(photos: List<ActivityImage>) =
        EditorPhotos(
            photos = photos,
            hadPhotos = true,
            enabled = true,
            onLoadImage = { path, _ -> photo(path) },
            onEdit = {},
        )

    @Composable
    private fun List(photos: List<ActivityImage>) =
        PhotoOrderList(
            photos = photos,
            onLoadImage = { path, _ -> photo(path) },
            onDone = {},
            onDismiss = {},
        )

    private companion object {
        fun photos(count: Int) =
            (1..count).map {
                ActivityImage(
                    id = "p$it",
                    sortOrder = it - 1,
                    preview = "p$it",
                    thumbnail = "p$it",
                    width = 1200,
                    height = 900,
                )
            }

        /** A stand-in photo: a landscape frame shaded from one colour to another. */
        fun photo(path: String): Bitmap {
            val hue = path.removePrefix("p").toInt() * 67f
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
