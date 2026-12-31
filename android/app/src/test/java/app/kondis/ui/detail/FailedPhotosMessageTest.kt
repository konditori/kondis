package app.kondis.ui.detail

import android.app.Application
import android.net.Uri
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.kondis.data.FailedPhotos
import app.kondis.data.PickedPhoto
import app.kondis.ui.theme.KondisTheme
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import retrofit2.HttpException
import retrofit2.Response
import java.io.IOException

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class FailedPhotosMessageTest {
    @get:Rule
    val compose = createComposeRule()

    private var tries = 0

    private fun photos(vararg numbers: Int) = numbers.map { PickedPhoto(it, Uri.EMPTY) }

    private fun show(failed: FailedPhotos) =
        compose.setContent { KondisTheme { FailedPhotosMessage(failed) { tries++ } } }

    @Test
    fun `names a photo that is too large, without another try`() {
        show(FailedPhotos(tooLarge = photos(3)))

        compose.onNodeWithText("Larger than the server allows: photo 3.").assertIsDisplayed()
        compose.onAllNodesWithText("Try again").assertCountEquals(0)
    }

    @Test
    fun `says that a firewall refused a photo, also when others did not arrive`() {
        val raw =
            okhttp3.Response
                .Builder()
                .code(403)
                .message("Forbidden")
                .protocol(Protocol.HTTP_1_1)
                .request(Request.Builder().url("http://localhost/").build())
                .header("cf-ray", "8f1e2d3c")
                .build()
        val block = HttpException(Response.error<Any>("<html>".toResponseBody(), raw))
        show(FailedPhotos(refused = photos(1), unsent = photos(2), cause = IOException("reset"), blocked = block))

        compose.onNodeWithText("The server did not accept photo 1.").assertIsDisplayed()
        compose.onNodeWithText("Cloudflare Ray ID: 8f1e2d3c", substring = true).assertIsDisplayed()
        compose.onNodeWithText("reset", substring = true).assertIsDisplayed()
    }

    @Test
    fun `names the first photos that did not arrive, says why, and sends them again`() {
        show(FailedPhotos(unsent = photos(2, 3, 4, 5, 6, 7, 8), canRetry = true, cause = IOException("reset")))

        compose
            .onNodeWithText("Could not upload photo 2, photo 3, photo 4, photo 5, photo 6 and 2 more.")
            .assertIsDisplayed()
        compose.onNodeWithText("reset", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(1, tries)
    }
}
