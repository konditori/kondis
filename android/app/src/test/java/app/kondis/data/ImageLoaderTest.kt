package app.kondis.data

import android.app.Application
import android.graphics.Bitmap
import android.os.SystemClock
import androidx.compose.ui.unit.IntSize
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.time.Duration.Companion.seconds

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], application = Application::class)
class ImageLoaderTest {
    private val app = CacheTestApp()
    private val path = "/api/v1/activity-images/image-1/preview"
    private val tile = IntSize(300, 400)

    init {
        app.imageFiles[path] = photo()
    }

    @After
    fun tearDown() = app.close()

    private fun photo(): ByteArray =
        ByteArrayOutputStream()
            .also {
                Bitmap.createBitmap(1440, 1080, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 80, it)
            }.toByteArray()

    private fun load(
        size: IntSize? = tile,
        loader: ImageLoader = app.images,
    ) = runBlocking { loader.load(path, size) }

    @Test
    fun `photos on their way hold up neither the feed nor each other beyond five at a time`() =
        runBlocking {
            val paths = List(8) { "/api/v1/activity-images/slow-$it/preview" }
            paths.forEach { app.imageFiles[it] = photo() }
            app.activities = listOf(testActivity(0))
            val answer = CountDownLatch(1)
            app.beforeSending = { if ("slow" in it) answer.await(20, TimeUnit.SECONDS) }
            val photos = paths.map { async(Dispatchers.IO) { app.images.load(it, tile) } }
            try {
                withTimeout(10.seconds) { while (app.paths("GET /api/v1/activity-images").size < 5) delay(5) }
                withTimeout(10.seconds) { app.repository.refresh() }
                assertEquals(5, app.paths("GET /api/v1/activity-images").size)
            } finally {
                answer.countDown()
            }
            photos.awaitAll().forEach { assertNotNull(it) }
        }

    private val requests get() = app.paths("GET $path").size

    private fun awaitFiles(expected: Int) {
        val deadline = System.nanoTime() + 10_000_000_000
        while (true) {
            val files = File(app.context.cacheDir, "images").walk().count { it.extension == "1" }
            if (files == expected) return
            check(System.nanoTime() < deadline) { "$files image files on disk, expected $expected" }
            Thread.sleep(10)
        }
    }

    @Test
    fun `an image is decoded no larger than its place needs`() {
        assertEquals(720 to 540, load()!!.let { it.width to it.height })
        assertEquals(1, sampleFor(1440, 1080, null))
        assertEquals(1, sampleFor(1440, 1080, IntSize(1080, 600)))
        assertEquals(2, sampleFor(1440, 1080, IntSize(720, 540)))
        assertEquals(1, sampleFor(1440, 1080, IntSize(721, 540)))
        assertEquals(4, sampleFor(1440, 1080, IntSize(228, 228)))
        assertEquals(1024, sampleFor(1440, 1080, IntSize.Zero))
    }

    @Test
    fun `an image in memory serves every place it is large enough for`() {
        val first = load()
        assertSame(first, load())
        assertSame(first, load(IntSize(100, 400)))
        val full = load(null)!!
        assertEquals(1440, full.width)
        assertSame(full, load())
        assertEquals(1, requests)
    }

    @Test
    fun `an image comes from the disk when the app has started again`() {
        load()
        app.down = true
        assertNotNull(load(loader = app.newImageLoader()))
        assertEquals(1, requests)
    }

    @Test
    fun `an image that several places ask for at once is downloaded once`() {
        val loads = runBlocking { List(5) { async(Dispatchers.Default) { app.images.load(path, tile) } }.awaitAll() }
        loads.forEach { assertSame(loads.first(), it) }
        assertEquals(1, requests)
    }

    @Test
    fun `a failed download is tried again`() {
        app.down = true
        assertNull(load())
        app.down = false
        assertNotNull(load())
    }

    @Test
    fun `an image in memory is read again after an hour`() {
        val first = load()
        SystemClock.setCurrentTimeMillis(SystemClock.uptimeMillis() + Duration.ofHours(1).toMillis())
        assertEquals(false, first === load())
    }

    @Test
    fun `signing out removes the images, and another account downloads its own`() {
        load()
        awaitFiles(1)
        runBlocking { app.settings.setAccessToken(null) }
        assertNull(load())
        awaitFiles(0)

        runBlocking { app.settings.setSession("token-2", "user-2", "user") }
        assertNotNull(load())
        assertEquals(2, requests)
    }

    @Test
    fun `the session is not sent to a media host`() {
        MockWebServer().use { media ->
            media.start()
            media.enqueue(MockResponse.Builder().body(Buffer().write(photo())).build())
            assertNotNull(runBlocking { app.images.load(media.url("/avatar.webp").toString()) })
            assertNull(media.takeRequest().headers["X-Kondis-Authorization"])
        }
        load()
        assertEquals(listOf<String?>("Bearer token-1"), app.tokens)
    }
}
