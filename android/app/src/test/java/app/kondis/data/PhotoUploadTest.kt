package app.kondis.data

import android.app.Application
import android.net.Uri
import app.kondis.model.ActivityImage
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.SerializationException
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import retrofit2.HttpException
import retrofit2.Response
import java.io.IOException
import java.net.SocketTimeoutException

/** Which photos are sent, how often, and what becomes of those that fail. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class PhotoUploadTest {
    private val tries = mutableListOf<Int>()

    private fun photos(count: Int) = List(count) { PickedPhoto(it + 1, Uri.parse("content://photos/${it + 1}")) }

    private fun answer(
        status: Int,
        body: String = "",
    ) = HttpException(Response.error<Any>(status, body.toResponseBody()))

    /** Sends the photos to a server that fails each one with the given errors, in turn, before it takes it. */
    private suspend fun send(
        count: Int,
        failures: Map<Int, List<Throwable>>,
    ): SentPhotos {
        val left = failures.mapValues { it.value.toMutableList() }
        return sendPhotos(photos(count)) { photo ->
            tries += photo.number
            left[photo.number]?.removeFirstOrNull()?.let { throw it }
            ActivityImage(id = "${photo.number}")
        }
    }

    private fun forever(error: Throwable) = List(100) { error }

    private fun List<PickedPhoto>.numbers() = map { it.number }

    private val SentPhotos.numbers get() = uploaded.map { it.id.toInt() }

    @Test
    fun `sends the photos after one that is too large`() =
        runTest {
            val sent = send(4, mapOf(2 to forever(answer(413))))

            assertEquals(listOf(1, 2, 3, 4), tries)
            assertEquals(listOf(1, 3, 4), sent.numbers)
            assertEquals(listOf(2), sent.failed.tooLarge.numbers())
            assertFalse(sent.failed.canRetry)
            assertNull(sent.failed.cause)
            assertEquals(0, currentTime)
        }

    @Test
    fun `goes on after a photo the server refuses, and does not send that one again`() =
        runTest {
            for (status in listOf(400, 409, 415, 422)) {
                tries.clear()
                val sent = send(3, mapOf(1 to forever(answer(status))))

                assertEquals(listOf(1, 2, 3), tries)
                assertEquals(listOf(1), sent.failed.refused.numbers())
                assertFalse(sent.failed.canRetry)
            }
        }

    @Test
    fun `sends a photo again that did not arrive, before the next one`() =
        runTest {
            val passing =
                listOf(IOException("reset"), SerializationException("<html>")) +
                    listOf(408, 429, 500, 503).map { answer(it) }
            for (error in passing) {
                val start = currentTime
                val sent = send(3, mapOf(2 to List(3) { error }))

                assertEquals(listOf(1, 2, 3), sent.numbers)
                assertTrue(sent.failed.isEmpty())
                assertEquals(1_000 + 4_000 + 10_000, currentTime - start)
            }
        }

    @Test
    fun `stops after 15 seconds of waiting when the connection stays away`() =
        runTest {
            val sent = send(45, (3..45).associateWith { forever(IOException("no route")) })

            assertEquals(listOf(1, 2, 3, 3, 3, 3), tries)
            assertEquals(15_000, currentTime)
            assertEquals(listOf(1, 2), sent.numbers)
            assertEquals((3..45).toList(), sent.failed.unsent.numbers())
            assertTrue(sent.failed.canRetry)
        }

    @Test
    fun `stops without another try when the server took too long`() =
        runTest {
            val sent = send(4, mapOf(2 to forever(SocketTimeoutException("timeout"))))

            assertEquals(listOf(1, 2), tries)
            assertEquals(0, currentTime)
            assertEquals(listOf(2, 3, 4), sent.failed.unsent.numbers())
            assertTrue(sent.failed.canRetry)
        }

    @Test
    fun `goes on after a photo that the server always fails on`() =
        runTest {
            val sent = send(6, mapOf(3 to forever(answer(500))))

            assertEquals(listOf(1, 2, 4, 5, 6), sent.numbers)
            assertEquals(15_000, currentTime)
            assertEquals(listOf(3), sent.failed.unsent.numbers())
            assertTrue(sent.failed.canRetry)
        }

    @Test
    fun `goes on after two such photos, and tries each of them again`() =
        runTest {
            val sent = send(6, mapOf(2 to forever(answer(500)), 4 to forever(answer(503))))

            assertEquals(listOf(1, 3, 5, 6), sent.numbers)
            assertEquals(4, tries.count { it == 4 })
            assertEquals(listOf(2, 4), sent.failed.unsent.numbers())
        }

    @Test
    fun `stops when the photo after one with only errors does not arrive either`() =
        runTest {
            for (error in listOf(answer(503), IOException("reset"), SocketTimeoutException())) {
                tries.clear()
                val start = currentTime
                val sent = send(6, mapOf(3 to forever(answer(503)), 4 to forever(error)))

                assertEquals(listOf(1, 2, 3, 3, 3, 3, 4), tries)
                assertEquals(15_000, currentTime - start)
                assertEquals(listOf(3, 4, 5, 6), sent.failed.unsent.numbers())
                assertTrue(sent.failed.canRetry)
            }
        }

    @Test
    fun `does not take a refused photo for a sign that the server is back`() =
        runTest {
            val failures = mapOf(1 to answer(502), 2 to answer(413), 3 to answer(502)).mapValues { forever(it.value) }
            val sent = send(5, failures)

            assertEquals(listOf(1, 1, 1, 1, 2, 3), tries)
            assertEquals(listOf(2), sent.failed.tooLarge.numbers())
            assertEquals(listOf(1, 3, 4, 5), sent.failed.unsent.numbers())
        }

    @Test
    fun `goes on after a photo that a firewall refused`() =
        runTest {
            val block = answer(403, "<!DOCTYPE html>")
            val sent = send(3, mapOf(2 to forever(block)))

            assertEquals(listOf(1, 2, 3), tries)
            assertEquals(listOf(2), sent.failed.refused.numbers())
            assertEquals(block, sent.failed.blocked)
            assertNull(sent.failed.cause)
            assertFalse(sent.failed.canRetry)
        }

    @Test
    fun `ends when it is cancelled, during a photo and between two tries`() =
        runTest {
            var result: SentPhotos? = null
            val sending =
                launch {
                    result =
                        sendPhotos(photos(3)) {
                            tries += it.number
                            awaitCancellation()
                        }
                }
            runCurrent()
            sending.cancelAndJoin()

            val waiting = launch { result = send(3, mapOf(1 to forever(answer(503)))) }
            advanceTimeBy(500)
            waiting.cancelAndJoin()
            advanceUntilIdle()

            assertTrue(sending.isCancelled && waiting.isCancelled)
            assertEquals(listOf(1, 1), tries)
            assertNull(result)
        }

    @Test
    fun `stops at once when no other try can help`() =
        runTest {
            for (error in listOf(401, 403, 404).map { answer(it) } + SignedOutException()) {
                tries.clear()
                val sent = send(4, mapOf(2 to forever(error)))

                assertEquals(listOf(1, 2), tries)
                assertEquals(listOf(2, 3, 4), sent.failed.unsent.numbers())
                assertFalse(sent.failed.canRetry)
                assertEquals(error, sent.failed.cause)
            }
            assertEquals(0, currentTime)
        }

    @Test
    fun `goes on after a photo that cannot be read, which can be tried again`() =
        runTest {
            val sent = send(3, mapOf(2 to forever(UnreadablePhotoException(null))))

            assertEquals(listOf(1, 2, 3), tries)
            assertEquals(listOf(1, 3), sent.numbers)
            assertEquals(listOf(2), sent.failed.unsent.numbers())
            assertTrue(sent.failed.canRetry)
        }
}
