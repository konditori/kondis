package app.kondis.data

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import retrofit2.HttpException
import java.io.IOException

private const val MAX_REASON_LENGTH = 200
private const val MAX_ERROR_BODY_BYTES = 8_192L

/**
 * Logs a failure the app recovers from, with its stack trace, so it reaches logcat in release builds too.
 * Connection and HTTP failures log as warnings, anything else as an error. Cancellation is not a failure:
 * it is rethrown, so a `runCatching` in a coroutine does not swallow it.
 */
fun logFailure(
    tag: String,
    message: String,
    error: Throwable,
) {
    if (error is CancellationException) throw error
    val line = "$message: ${error.failureReason()}"
    if (error is IOException || error is HttpException) Log.w(tag, line, error) else Log.e(tag, line, error)
}

/** [logFailure] for a [Result]: logs its failure, if any, and passes the result on. */
fun <T> Result<T>.logFailure(
    tag: String,
    message: String,
): Result<T> = onFailure { logFailure(tag, message, it) }

/**
 * A short, untranslated reason for this failure, to show under a translated message: for an [HttpException]
 * the HTTP status with the server's message, or with a note that a firewall refused the request; the message of
 * an [IOException]; and otherwise the exception's class name and message. Never a stack trace.
 */
fun Throwable.failureReason(): String {
    val reason =
        when (this) {
            is HttpException -> listOfNotNull("HTTP ${code()}", serverMessage() ?: firewallNote()).joinToString(": ")
            is IOException -> message?.takeIf(String::isNotBlank) ?: javaClass.simpleName
            else -> listOfNotNull(javaClass.simpleName, message?.takeIf(String::isNotBlank)).joinToString(": ")
        }
    return if (reason.length > MAX_REASON_LENGTH) reason.take(MAX_REASON_LENGTH - 1) + "…" else reason
}

/**
 * Whether a refusal came from a firewall in front of the server, such as Cloudflare's WAF, rather than from
 * Kondis: a 403 with an HTML page where the server answers with JSON.
 */
fun isFirewallBlock(
    status: Int,
    body: String?,
): Boolean = status == 403 && body?.trimStart()?.startsWith("<") == true

/** Whether a firewall in front of the server refused this request; see [isFirewallBlock]. */
fun HttpException.isFirewallBlock(): Boolean = isFirewallBlock(code(), peekErrorBody())

/**
 * Whether the uploaded file itself was refused, so sending it again gives the same answer: it is too large, for Kondis
 * or for a proxy in front of it, or Kondis says that it is not valid.
 */
fun Throwable.refusesFile(): Boolean =
    this is HttpException && (code() == 413 || (code() in setOf(400, 415, 422) && serverMessage() != null))

/** Whether the next upload would fail like this one: no connection, no valid sign-in, or a server that is not there. */
fun Throwable.stopsEveryUpload(): Boolean =
    this is IOException || (this is HttpException && code() in setOf(401, 404, 408, 429, 502, 503, 504))

/** The response's Cloudflare Ray ID, with which the server's administrator finds the request in Cloudflare's logs. */
fun HttpException.cloudflareRay(): String? =
    response()
        ?.headers()
        ?.get("cf-ray")
        ?.trim()
        ?.takeIf(String::isNotEmpty)

/**
 * Whether Kondis itself no longer accepts the session. A proxy, gateway or firewall in front of it can answer 401, 403
 * or 404 too, but without the `statusCode` that Kondis puts in its errors.
 */
fun HttpException.rejectsSession(): Boolean =
    code() in setOf(401, 403) && errorBody()?.get("statusCode") == JsonPrimitive(code())

private fun HttpException.firewallNote(): String? {
    if (!isFirewallBlock()) return null
    val ray = cloudflareRay()
    return if (ray != null) "refused by a firewall (Cloudflare Ray ID $ray)" else "refused by a firewall"
}

/**
 * The start of the error body, or null when there is none or it cannot be read. Reads a peek of the body,
 * which Retrofit buffers for errors, so the body stays readable.
 */
private fun HttpException.peekErrorBody(): String? {
    val body = response()?.errorBody() ?: return null
    return try {
        val source = body.source().peek()
        source.request(MAX_ERROR_BODY_BYTES)
        source.buffer.readUtf8(minOf(source.buffer.size, MAX_ERROR_BODY_BYTES))
    } catch (_: IOException) {
        null
    }
}

/**
 * The `message` of a Kondis error body (`{"message": …, "error": …, "statusCode": …}`), or null when the body
 * is not one, as with an HTML page from a proxy in front of the server.
 */
private fun HttpException.serverMessage(): String? {
    // Not every error body is JSON; a body that is not leaves the status alone to explain the failure.
    val root = errorBody() ?: return null
    return (root["message"] ?: root["error"])?.let(::messageText)?.takeIf(String::isNotBlank)
}

private fun HttpException.errorBody(): JsonObject? =
    peekErrorBody()?.let { text -> runCatching { Json.parseToJsonElement(text) }.getOrNull() as? JsonObject }

private fun messageText(element: JsonElement): String? =
    when (element) {
        is JsonPrimitive -> if (element.isString) element.content else null
        is JsonArray -> element.mapNotNull(::messageText).joinToString("; ")
        else -> null
    }
