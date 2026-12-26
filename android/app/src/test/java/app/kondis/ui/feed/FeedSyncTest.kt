package app.kondis.ui.feed

import android.app.Application
import android.os.Looper
import androidx.lifecycle.ViewModelStore
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkManager
import androidx.work.impl.WorkManagerImpl
import app.kondis.data.CacheTestApp
import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.data.testActivity
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** The feed's button that sends queued workouts. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class FeedSyncTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val app = CacheTestApp(listOf(testActivity(0)))
    private val viewModels = ViewModelStore()
    private val uploads get() = app.paths("POST /api/v1/upload/activity").size

    @After
    fun tearDown() {
        viewModels.clear()
        app.close()
        WorkManagerImpl.setDelegate(null)
    }

    @Test
    fun `pressing it again while it sends does not start another try`() {
        WorkManagerImpl.setDelegate(WorkManagerImpl(context, Configuration.Builder().build()))
        val answerUpload = CountDownLatch(1)
        app.down = true
        app.beforeSending = { if (it.endsWith("/upload/activity")) answerUpload.await(10, TimeUnit.SECONDS) }
        val gpx = folder.newFile().apply { writeText("<gpx/>") }
        runBlocking {
            app.dao.upsertQueuedWorkout(
                QueuedWorkoutEntity(app.accountKey, "local-1", gpx.path, "Run", "2026-12-23T11:00:00Z"),
            )
        }
        val feed = app.feedViewModel().also { viewModels.put("feed", it) }

        repeat(5) { feed.syncQueuedWorkouts() }
        await("the upload") { uploads == 1 }
        answerUpload.countDown()
        await("the sync to be left to WorkManager") { isSyncQueued() }
        // Time for tries that wait for this one, if there are any.
        repeat(50) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        assertEquals(1, uploads)

        feed.syncQueuedWorkouts()
        await("another try") { uploads == 2 }
    }

    private fun isSyncQueued() =
        WorkManager
            .getInstance(context)
            .getWorkInfosForUniqueWork("queued-workout-sync")
            .get()
            .isNotEmpty()

    private fun await(
        what: String,
        done: () -> Boolean,
    ) {
        repeat(1_000) {
            shadowOf(Looper.getMainLooper()).idle()
            if (done()) return
            Thread.sleep(10)
        }
        throw AssertionError("Waited too long for $what; ${app.requests}")
    }
}
