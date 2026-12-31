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
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.kondis.ui.theme.Kondis
import app.kondis.ui.theme.KondisTheme
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import org.junit.Rule
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Renders screens on the page's background for design review; images land in app/build/outputs/roborazzi. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], application = Application::class)
abstract class ScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @OptIn(ExperimentalRoborazziApi::class)
    protected fun capture(
        name: String,
        dark: Boolean = false,
        padding: Dp = 0.dp,
        sheet: Boolean = false,
        content: @Composable () -> Unit,
    ) {
        compose.setContent {
            KondisTheme(darkTheme = dark) {
                Column(Modifier.fillMaxSize().background(Kondis.colors.page).padding(padding)) { content() }
            }
        }
        val path = "build/outputs/roborazzi/$name.png"
        // A modal sheet is its own window, so it only shows up in a capture of the whole screen.
        if (sheet) captureScreenRoboImage(path) else compose.onRoot().captureRoboImage(path)
    }

    /** A stand-in photo, shaded from one colour to another. The number in [path] picks the colours. */
    protected fun photo(
        path: String,
        width: Int = 400,
        height: Int = 300,
    ): Bitmap {
        val hue = path.drop(1).toInt() * 67f
        val top = Color.HSVToColor(floatArrayOf(hue % 360, 0.45f, 0.85f))
        val bottom = Color.HSVToColor(floatArrayOf((hue + 40) % 360, 0.6f, 0.45f))
        val shade = LinearGradient(0f, 0f, 0f, height.toFloat(), top, bottom, Shader.TileMode.CLAMP)
        return Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { bitmap ->
            Canvas(bitmap).drawPaint(Paint().apply { shader = shade })
        }
    }
}
