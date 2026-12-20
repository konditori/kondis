package app.kondis.video

import app.kondis.data.isFirewallBlock
import app.kondis.model.ActivityVideoUpload
import app.kondis.takeout.ArchiveReadException
import app.kondis.takeout.chunkLength
import app.kondis.takeout.retryDelayMillis
import kotlinx.coroutines.delay
import retrofit2.HttpException
import java.io.IOException

/** Failures in a row, of sending or of the server taking nothing new, after which a video upload gives up. */
const val MAX_VIDEO_CHUNK_FAILURES = 8

/** The status of a video the server still takes bytes for. */
const val VIDEO_STATUS_UPLOADING = "uploading"

/**
 * Sends a video's bytes, a chunk at a time from what the server holds, until it holds them all or stops taking
 * them, and returns the server's last answer. [send] sends the `length` bytes at `offset`; [status] asks the
 * server how much it holds.
 *
 * The server's `received` always decides the next offset: a chunk it already had answers with a `received`
 * past it, and a 409 (an offset past what it holds) is followed by asking it. Lost connections, 5xx, 429 and
 * firewall refusals are retried after a growing wait, each time from what the server says it holds; other
 * refusals, and a file that can no longer be read, end the upload by throwing.
 */
suspend fun sendVideoChunks(
    initial: ActivityVideoUpload,
    send: suspend (offset: Long, length: Long) -> ActivityVideoUpload,
    status: suspend () -> ActivityVideoUpload,
    wait: suspend (Long) -> Unit = { delay(it) },
    maxFailures: Int = MAX_VIDEO_CHUNK_FAILURES,
): ActivityVideoUpload {
    var current = initial
    var failures = 0
    while (true) {
        val upload = current.upload ?: return current
        if (current.video.status != VIDEO_STATUS_UPLOADING || upload.received >= upload.size) return current
        val offset = upload.received
        val length = chunkLength(offset, upload.chunkSize, upload.size)
        val failure: Exception =
            try {
                val answer = send(offset, length)
                val received = answer.upload?.received
                if (answer.video.status != VIDEO_STATUS_UPLOADING || received == null || received > offset) {
                    current = answer
                    failures = 0
                    continue
                }
                // A 200 that holds nothing new would send the same chunk forever.
                current = answer
                IOException("The server kept no bytes of the chunk at $offset")
            } catch (error: ArchiveReadException) {
                throw error
            } catch (error: HttpException) {
                if (!error.isRetryable()) throw error
                error
            } catch (error: IOException) {
                error
            }
        if (++failures > maxFailures) throw failure
        // A 409 needs no wait: the server is there, it holds a different offset.
        if (!(failure is HttpException && failure.code() == 409)) wait(retryDelayMillis(failures))
        current = resync(current, status)
    }
}

/** What the server says it holds, or [current] when it cannot be asked right now. */
private suspend fun resync(
    current: ActivityVideoUpload,
    status: suspend () -> ActivityVideoUpload,
): ActivityVideoUpload =
    try {
        status()
    } catch (_: IOException) {
        current
    } catch (error: HttpException) {
        if (error.isRetryable()) current else throw error
    }

private fun HttpException.isRetryable(): Boolean = code() == 409 || code() == 429 || code() >= 500 || isFirewallBlock()
