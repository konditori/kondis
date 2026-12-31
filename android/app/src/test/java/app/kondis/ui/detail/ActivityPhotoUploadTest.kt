package app.kondis.ui.detail

import android.app.Application
import android.net.Uri
import android.os.Looper
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.PickedPhoto
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityImage
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import app.kondis.takeout.TakeoutDocuments
import app.kondis.video.ActivityVideoUploads
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.SocketEffect
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Photos sent from an activity's screen when some of them fail. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityPhotoUploadTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val viewModels = ViewModelStore()

    /** Every photo that came, as `activity/photo`. */
    private val sent = CopyOnWriteArrayList<String>()

    /** The photos on the server, which keeps each one once. */
    private val stored = CopyOnWriteArrayList<String>()

    /** What happens to a photo instead of being stored. */
    @Volatile
    private var refuse: (String) -> MockResponse? = { null }

    /** Holds back the answers to photos until it is open. */
    @Volatile
    private var answers = CountDownLatch(0)

    init {
        server.api = { method, path ->
            when {
                method != "GET" -> null
                path.endsWith("/a") -> activity("a")
                path.endsWith("/b") -> activity("b")
                else -> null
            }
        }
        server.photos = { path, photo ->
            val name = path.split('/').let { it[it.size - 2] } + "/$photo"
            sent += name
            answers.await(10, TimeUnit.SECONDS)
            refuse(photo) ?: taken(name)
        }
    }

    private fun taken(name: String): MockResponse {
        stored.addIfAbsent(name)
        return MockResponse(code = 201, body = """{"id":"$name"}""")
    }

    @After
    fun tearDown() {
        answers.countDown()
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun activity(id: String) =
        server.json.encodeToString(
            ActivityDetail.serializer(),
            ActivityDetail(
                id = id,
                sport = "running",
                name = id,
                description = null,
                excludeFromRankings = false,
                startedAt = "2026-12-20T10:00:00Z",
                timezoneOffsetMinutes = 60,
                metrics = null,
                createdAt = "2026-12-20T11:00:00Z",
                updatedAt = "2026-12-20T11:00:00Z",
                track = null,
                analysis = null,
                bestEfforts = null,
                matchedRouteCount = null,
                images = stored.filter { it.startsWith("$id/") }.map { ActivityImage(id = it) },
            ),
        )

    private fun open(): ActivityDetailViewModel {
        val activities =
            ActivityRepository(
                server.context,
                database.activityDao(),
                server.apiFactory,
                server.settings,
                server.json,
                ImageLoader(server.context, server.apiFactory, server.settings),
            )
        val strength =
            StrengthRepository(
                database,
                server.apiFactory,
                server.settings,
                StrengthNotifications(server.context),
                DeviceLocation(server.context),
                server.context,
            )
        val videos =
            ActivityVideoUploads(server.settings, server.apiFactory, TakeoutDocuments(server.context), activities)
        return ActivityDetailViewModel(activities, server.events, strength, videos)
            .also { viewModels.put("activity", it) }
            .also { it.show("a") }
    }

    private fun ActivityDetailViewModel.show(id: String) {
        load(id)
        server.await("activity $id") { state.value.activity?.id == id }
    }

    /** Files that hold their own number. */
    private fun photos(count: Int) =
        List(count) { Uri.fromFile(folder.newFile("${it + 1}.jpg").apply { writeText("${it + 1}") }) }

    /** Runs until [condition] holds, and lets the waits between tries pass at once. */
    private fun awaitTries(condition: () -> Boolean) =
        server.await("the photos") {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(100))
            condition()
        }

    private fun List<PickedPhoto>.numbers() = map { it.number }

    @Test
    fun `the photos after one that is too large arrive`() {
        refuse = { if (it == "2") MockResponse(code = 413) else null }
        val activity = open()
        activity.uploadImages(photos(3))

        server.await("the message") { activity.state.value.failedPhotos != null }
        server.await("the photos") {
            activity.state.value.activity
                ?.images
                ?.map { it.id } == listOf("a/1", "a/3")
        }

        assertEquals(listOf("a/1", "a/2", "a/3"), sent)
        val failed = activity.state.value.failedPhotos!!
        assertEquals(listOf(2), failed.tooLarge.numbers())
        assertFalse(failed.canRetry)
        assertFalse(activity.state.value.uploadingPhotos)
        assertNull(activity.state.value.photoError)
    }

    @Test
    fun `a photo whose answer is lost shows once`() {
        var lost = false
        refuse = { photo ->
            if (photo == "2" && !lost) {
                lost = true
                taken("a/2")
                MockResponse.Builder().onResponseStart(SocketEffect.CloseSocket()).build()
            } else {
                null
            }
        }
        val activity = open()
        activity.uploadImages(photos(3))

        awaitTries {
            activity.state.value.activity
                ?.images
                ?.size == 3
        }

        assertEquals(listOf("a/1", "a/2", "a/2", "a/3"), sent)
        assertEquals(
            listOf("a/1", "a/2", "a/3"),
            activity.state.value.activity
                ?.images
                ?.map { it.id },
        )
        assertNull(activity.state.value.failedPhotos)
    }

    @Test
    fun `a long outage says which photos are missing, and only the rest is sent again`() {
        refuse = { if (it == "1") MockResponse(code = 400) else MockResponse(code = 503) }
        val activity = open()
        activity.uploadImages(photos(45))

        awaitTries { activity.state.value.failedPhotos != null }

        assertEquals(listOf("a/1", "a/2", "a/2", "a/2", "a/2", "a/3"), sent)
        var failed = activity.state.value.failedPhotos!!
        assertEquals(listOf(1), failed.refused.numbers())
        assertEquals((2..45).toList(), failed.unsent.numbers())
        assertTrue(failed.canRetry)

        refuse = { null }
        sent.clear()
        activity.retryPhotos()
        assertNull(activity.state.value.failedPhotos)
        server.await("the rest") { activity.state.value.failedPhotos != null }

        assertEquals((2..45).map { "a/$it" }, sent)
        failed = activity.state.value.failedPhotos!!
        assertEquals(listOf(1), failed.refused.numbers())
        assertTrue(failed.unsent.isEmpty())
        assertFalse(failed.canRetry)
    }

    @Test
    fun `the photos after one that always fails arrive, and that one can be sent again`() {
        refuse = { if (it == "3") MockResponse(code = 500) else null }
        val activity = open()
        activity.uploadImages(photos(6))
        awaitTries { !activity.state.value.uploadingPhotos }

        assertEquals(listOf("a/1", "a/2", "a/4", "a/5", "a/6"), stored)
        assertEquals(
            listOf(3),
            activity.state.value.failedPhotos!!
                .unsent
                .numbers(),
        )

        refuse = { null }
        activity.retryPhotos()
        server.await("the last photo") { stored.size == 6 && !activity.state.value.uploadingPhotos }
        assertNull(activity.state.value.failedPhotos)
    }

    @Test
    fun `signing out during a photo ends it, and sends no other`() {
        answers = CountDownLatch(1)
        val activity = open()
        activity.uploadImages(photos(3))
        server.await("the first photo") { sent.size == 1 }

        runBlocking { server.settings.setAccessToken(null) }
        server.await("the photos to be forgotten") { !activity.state.value.uploadingPhotos }
        answers.countDown()
        server.settle()

        assertEquals(listOf("a/1"), sent)
        assertNull(activity.state.value.failedPhotos)
    }

    @Test
    fun `photos stay with their activity when another one is opened`() {
        answers = CountDownLatch(1)
        refuse = { if (it == "2") MockResponse(code = 413) else null }
        val activity = open()
        activity.uploadImages(photos(3))
        server.await("the first photo") { sent.size == 1 }

        activity.show("b")
        assertFalse(activity.state.value.uploadingPhotos)
        answers.countDown()
        server.await("the other photos") { stored.size == 2 }
        server.settle()

        assertEquals(listOf("a/1", "a/2", "a/3"), sent)
        assertNull(activity.state.value.failedPhotos)
        assertFalse(activity.state.value.uploadingPhotos)
        assertTrue(
            activity.state.value.processingPhotoIds
                .isEmpty(),
        )
    }

    @Test
    fun `a message about photos goes with its activity`() {
        refuse = { MockResponse(code = 413) }
        val activity = open()
        activity.uploadImages(photos(1))
        server.await("the message") { activity.state.value.failedPhotos != null }

        activity.show("b")
        assertNull(activity.state.value.failedPhotos)
        activity.show("a")
        assertNull(activity.state.value.failedPhotos)
    }

    @Test
    fun `signing out stops the photos and forgets them`() {
        refuse = { MockResponse(code = 503) }
        val activity = open()
        activity.uploadImages(photos(3))
        server.await("the first try") { sent.size == 1 }

        runBlocking { server.settings.setAccessToken(null) }
        server.await("the photos to be forgotten") { !activity.state.value.uploadingPhotos }
        server.signIn()
        activity.load("a")
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(20))
        server.settle()

        assertEquals(listOf("a/1"), sent)
        assertNull(activity.state.value.failedPhotos)
    }

    @Test
    fun `signing out forgets the photos that wait for another try`() {
        refuse = { MockResponse(code = 503) }
        val activity = open()
        activity.uploadImages(photos(2))
        awaitTries { activity.state.value.failedPhotos != null }

        runBlocking { server.settings.setAccessToken(null) }

        server.await("the photos to be forgotten") { activity.state.value.failedPhotos == null }
    }
}
