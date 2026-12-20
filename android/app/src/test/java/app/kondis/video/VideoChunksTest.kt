package app.kondis.video

import app.kondis.model.ActivityImage
import app.kondis.model.ActivityVideoUpload
import app.kondis.model.VideoUploadProgress
import app.kondis.takeout.ArchiveReadException
import kotlinx.coroutines.test.runTest
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response
import java.io.IOException

class VideoChunksTest {
    private fun state(
        received: Long,
        size: Long = 25,
        chunkSize: Long = 10,
        status: String = VIDEO_STATUS_UPLOADING,
    ) = ActivityVideoUpload(
        video = ActivityImage(id = "video-1", kind = ActivityImage.KIND_VIDEO, status = status),
        upload = VideoUploadProgress(size = size, received = received, chunkSize = chunkSize),
    )

    private fun http(code: Int) = HttpException(Response.error<Any>(code, "{}".toResponseBody()))

    /** A server holding [received] bytes that stores each chunk it is sent at the right offset. */
    private class FakeServer(
        var received: Long = 0,
        val size: Long = 25,
        val chunkSize: Long = 10,
    ) {
        val sent = mutableListOf<Pair<Long, Long>>()
        val failures = ArrayDeque<Throwable>()
        var statusCalls = 0

        fun answer(): ActivityVideoUpload =
            ActivityVideoUpload(
                video =
                    ActivityImage(
                        id = "video-1",
                        kind = ActivityImage.KIND_VIDEO,
                        status = if (received >= size) "pending" else VIDEO_STATUS_UPLOADING,
                    ),
                upload = VideoUploadProgress(size = size, received = received, chunkSize = chunkSize),
            )

        suspend fun send(
            offset: Long,
            length: Long,
        ): ActivityVideoUpload {
            sent += offset to length
            failures.removeFirstOrNull()?.let { throw it }
            if (offset > received) throw HttpException(Response.error<Any>(409, "{}".toResponseBody()))
            if (offset == received) received += length
            return answer()
        }

        suspend fun status(): ActivityVideoUpload {
            statusCalls++
            return answer()
        }
    }

    @Test
    fun `sends every chunk in order, the last one short`() =
        runTest {
            val server = FakeServer()
            val result = sendVideoChunks(state(0), server::send, server::status, wait = {})
            assertEquals(listOf(0L to 10L, 10L to 10L, 20L to 5L), server.sent)
            assertEquals("pending", result.video.status)
            assertEquals(25L, result.upload?.received)
        }

    @Test
    fun `resumes from what the server holds`() =
        runTest {
            val server = FakeServer(received = 20)
            sendVideoChunks(state(20), server::send, server::status, wait = {})
            assertEquals(listOf(20L to 5L), server.sent)
        }

    @Test
    fun `a 409 asks the server where it is and goes on from there without waiting`() =
        runTest {
            // The client thinks the server has 20 bytes; it has only 10.
            val server = FakeServer(received = 10)
            val waits = mutableListOf<Long>()
            sendVideoChunks(state(20), server::send, server::status, wait = { waits += it })
            assertEquals(listOf(20L to 5L, 10L to 10L, 20L to 5L), server.sent)
            assertEquals(1, server.statusCalls)
            assertTrue(waits.isEmpty())
        }

    @Test
    fun `a chunk the server already had continues at its received`() =
        runTest {
            // A retry after a lost response: the server already holds 20 bytes, the client resends from 10.
            val server = FakeServer(received = 20)
            sendVideoChunks(state(10), server::send, server::status, wait = {})
            assertEquals(listOf(10L to 10L, 20L to 5L), server.sent)
        }

    @Test
    fun `lost connections and server errors are retried after a growing wait`() =
        runTest {
            val server = FakeServer()
            server.failures += IOException("reset")
            server.failures += http(503)
            server.failures += http(429)
            val waits = mutableListOf<Long>()
            val result = sendVideoChunks(state(0), server::send, server::status, wait = { waits += it })
            assertEquals(listOf(1_000L, 2_000L, 4_000L), waits)
            assertEquals(3, server.statusCalls)
            assertEquals(25L, result.upload?.received)
        }

    @Test
    fun `gives up after too many failures in a row`() =
        runTest {
            val server = FakeServer()
            repeat(4) { server.failures += IOException("offline") }
            val error =
                runCatching { sendVideoChunks(state(0), server::send, server::status, wait = {}, maxFailures = 3) }
                    .exceptionOrNull()
            assertTrue(error is IOException)
            assertEquals(4, server.sent.size)
        }

    @Test
    fun `other refusals end the upload at once`() =
        runTest {
            val server = FakeServer()
            server.failures += http(400)
            val error =
                runCatching {
                    sendVideoChunks(
                        state(0),
                        server::send,
                        server::status,
                        wait = {},
                    )
                }.exceptionOrNull()
            assertEquals(400, (error as HttpException).code())
            assertEquals(1, server.sent.size)
        }

    @Test
    fun `a file that cannot be read is not retried`() {
        val server = FakeServer()
        server.failures += ArchiveReadException("gone")
        assertThrows(ArchiveReadException::class.java) {
            kotlinx.coroutines.runBlocking { sendVideoChunks(state(0), server::send, server::status, wait = {}) }
        }
        assertEquals(1, server.sent.size)
    }

    @Test
    fun `stops when the server no longer takes chunks`() =
        runTest {
            val initial = state(10, status = "failed")
            val result = sendVideoChunks(initial, { _, _ -> error("nothing should be sent") }, { error("no status") })
            assertSame(initial, result)
        }

    @Test
    fun `a 409 for a video that stopped taking chunks ends with the server's state`() =
        runTest {
            var calls = 0
            val result =
                sendVideoChunks(
                    state(0),
                    send = { _, _ ->
                        calls++
                        throw http(409)
                    },
                    status = { state(0, status = "failed") },
                    wait = {},
                )
            assertEquals(1, calls)
            assertEquals("failed", result.video.status)
        }

    @Test
    fun `an answer that holds nothing new counts as a failure`() =
        runTest {
            val error =
                runCatching {
                    sendVideoChunks(state(0), { _, _ -> state(0) }, { state(0) }, wait = {}, maxFailures = 2)
                }.exceptionOrNull()
            assertTrue(error is IOException)
        }
}
