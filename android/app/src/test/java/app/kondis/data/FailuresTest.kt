package app.kondis.data

import app.kondis.ui.components.ActionError
import app.kondis.ui.components.toActionError
import kotlinx.coroutines.CancellationException
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response
import java.io.IOException
import java.net.SocketTimeoutException

class FailuresTest {
    private fun httpError(
        code: Int,
        body: String,
        type: String = "application/json",
    ) = HttpException(Response.error<Unit>(code, body.toResponseBody(type.toMediaType())))

    @Test
    fun `an HTTP failure gives its status and the server's message`() {
        val error = httpError(409, """{"message":"Finish the workout first","error":"Conflict","statusCode":409}""")

        assertEquals("HTTP 409: Finish the workout first", error.failureReason())
    }

    @Test
    fun `reading the reason leaves the error body for the next reader`() {
        val error = httpError(400, """{"message":"Invalid request","statusCode":400}""")

        error.failureReason()

        assertEquals("HTTP 400: Invalid request", error.failureReason())
        assertEquals(
            """{"message":"Invalid request","statusCode":400}""",
            error.response()?.errorBody()?.string(),
        )
    }

    @Test
    fun `an HTTP failure without a JSON body gives the status alone`() {
        val error = httpError(502, "<html><body>Bad gateway</body></html>", "text/html")

        assertEquals("HTTP 502", error.failureReason())
    }

    @Test
    fun `only an HTML 403 counts as a firewall block`() {
        assertTrue(isFirewallBlock(403, "\n<!DOCTYPE html><title>Attention Required! | Cloudflare</title>"))
        assertFalse(isFirewallBlock(403, """{"message":"Forbidden"}"""))
        assertFalse(isFirewallBlock(403, null))
        assertFalse(isFirewallBlock(502, "<html>Bad gateway</html>"))
    }

    @Test
    fun `a firewall refusal says so and gives the Cloudflare Ray ID`() {
        val page = "<!DOCTYPE html><title>Attention Required! | Cloudflare</title>"
        val blocked =
            HttpException(
                Response.error<Unit>(
                    page.toResponseBody("text/html".toMediaType()),
                    okhttp3.Response
                        .Builder()
                        .code(403)
                        .message("Forbidden")
                        .protocol(Protocol.HTTP_1_1)
                        .header("cf-ray", "9b1f2c3d4e5f6a7b-ARN")
                        .request(Request.Builder().url("https://kondis.example/api/v1/activities/a1/images").build())
                        .build(),
                ),
            )

        assertTrue(blocked.isFirewallBlock())
        assertEquals("9b1f2c3d4e5f6a7b-ARN", blocked.cloudflareRay())
        assertEquals(
            "HTTP 403: refused by a firewall (Cloudflare Ray ID 9b1f2c3d4e5f6a7b-ARN)",
            blocked.failureReason(),
        )
        assertEquals("HTTP 403: refused by a firewall", httpError(403, page, "text/html").failureReason())
    }

    @Test
    fun `a list of validation messages is joined`() {
        val error = httpError(400, """{"message":["name is required","sets must not be empty"]}""")

        assertEquals("HTTP 400: name is required; sets must not be empty", error.failureReason())
    }

    @Test
    fun `a connection failure gives its message`() {
        assertEquals("timeout", SocketTimeoutException("timeout").failureReason())
        assertEquals("IOException", IOException().failureReason())
    }

    @Test
    fun `any other failure gives its class name and message`() {
        assertEquals("IllegalStateException: Workout is gone", IllegalStateException("Workout is gone").failureReason())
        assertEquals("NullPointerException", NullPointerException().failureReason())
    }

    @Test
    fun `a long reason is cut short`() {
        val reason = IOException("x".repeat(500)).failureReason()

        assertEquals(200, reason.length)
        assertEquals('…', reason.last())
    }

    @Test
    fun `an action error keeps the translation key and adds the reason`() {
        val error = httpError(502, """{"message":"Bad Gateway"}""")

        assertEquals(
            ActionError("strength_start_failed", "HTTP 502: Bad Gateway"),
            error.toActionError("strength_start_failed"),
        )
    }

    @Test
    fun `cancellation is rethrown, not logged as a failure`() {
        assertThrows(CancellationException::class.java) {
            runCatching<Unit> { throw CancellationException("left the screen") }.logFailure("Test", "Never logged")
        }
    }
}
