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
 * A short, untranslated reason for this failure, to show under a translated message: the HTTP status and the
 * server's message for an [HttpException], the message of an [IOException], and otherwise the exception's
 * class name and message. Never a stack trace.
 */
fun Throwable.failureReason(): String {
    val reason =
        when (this) {
            is HttpException -> listOfNotNull("HTTP ${code()}", serverMessage()).joinToString(": ")
            is IOException -> message?.takeIf(String::isNotBlank) ?: javaClass.simpleName
            else -> listOfNotNull(javaClass.simpleName, message?.takeIf(String::isNotBlank)).joinToString(": ")
        }
    return if (reason.length > MAX_REASON_LENGTH) reason.take(MAX_REASON_LENGTH - 1) + "…" else reason
}

/**
 * The `message` of a Kondis error body (`{"message": …, "error": …, "statusCode": …}`), or null when the body
 * is not one, as with an HTML page from a proxy in front of the server. Reads a peek of the body, which
 * Retrofit buffers for errors, so the body stays readable.
 */
private fun HttpException.serverMessage(): String? {
    val body = response()?.errorBody() ?: return null
    val text =
        try {
            val source = body.source().peek()
            source.request(MAX_ERROR_BODY_BYTES)
            source.buffer.readUtf8(minOf(source.buffer.size, MAX_ERROR_BODY_BYTES))
        } catch (_: IOException) {
            // A body that cannot be read leaves the status alone to explain the failure.
            return null
        }
    // Not every error body is JSON; a body that is not leaves the status alone to explain the failure.
    val root = runCatching { Json.parseToJsonElement(text) }.getOrNull() as? JsonObject ?: return null
    return (root["message"] ?: root["error"])?.let(::messageText)?.takeIf(String::isNotBlank)
}

private fun messageText(element: JsonElement): String? =
    when (element) {
        is JsonPrimitive -> if (element.isString) element.content else null
        is JsonArray -> element.mapNotNull(::messageText).joinToString("; ")
        else -> null
    }
