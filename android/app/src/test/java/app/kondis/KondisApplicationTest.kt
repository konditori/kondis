package app.kondis

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.impl.WorkManagerImpl
import app.kondis.data.FakeAndroidKeyStore
import app.kondis.data.announceNetwork
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.local.ActivityDaoEntryPoint
import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.data.settings.SettingsRepository
import dagger.hilt.android.EntryPointAccessors
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(application = KondisApplication::class, sdk = [35])
class KondisApplicationTest {
    /** WorkManager is one per process, which here runs more than one app. */
    @After
    fun tearDown() = WorkManagerImpl.setDelegate(null)

    @Test
    fun `opening the app tries a queued workout again`() {
        val app = ApplicationProvider.getApplicationContext<KondisApplication>()
        // Android creates this provider of the manifest before the app, Robolectric only when asked. It tells the
        // app when it is opened.
        checkNotNull(app.contentResolver.acquireContentProviderClient("${app.packageName}.androidx-startup")).close()
        val uploads = AtomicInteger()
        val server = MockWebServer()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.url.encodedPath.endsWith("/upload/activity")) uploads.incrementAndGet()
                    return MockResponse(code = 503)
                }
            }
        server.start()
        FakeAndroidKeyStore.install()
        val serverUrl = server.url("/").toString().trimEnd('/')
        val gpx = File(app.filesDir, "kondis-1.gpx").apply { writeText("<gpx/>") }
        runBlocking {
            SettingsRepository(app, SecureSessionStore(app)).apply {
                setServerUrl(serverUrl)
                setSession("token", "user-1", "user")
            }
            EntryPointAccessors
                .fromApplication(app, ActivityDaoEntryPoint::class.java)
                .activityDao()
                .upsertQueuedWorkout(
                    QueuedWorkoutEntity("$serverUrl|user-1", "local-1", gpx.path, "Run", "2026-12-23T11:00:00Z"),
                )
        }
        app.activityRepository.get().requestQueuedWorkoutSync()
        await("the first try") { uploads.get() == 1 && waitsToTryAgain(app) }

        ActivityScenario.launch(ComponentActivity::class.java).use {
            await("another try") { uploads.get() == 2 }
            // The sync itself still waits, in case the app is closed before that try gets anywhere.
            assertTrue(waitsToTryAgain(app))
        }
        WorkManager
            .getInstance(app)
            .cancelAllWork()
            .result
            .get()
        server.close()
    }

    private fun waitsToTryAgain(app: KondisApplication): Boolean {
        val sync =
            WorkManager
                .getInstance(app)
                .getWorkInfosForUniqueWork("queued-workout-sync")
                .get()
                .single()
        return sync.state == WorkInfo.State.ENQUEUED && sync.runAttemptCount == 1
    }

    private fun await(
        what: String,
        done: () -> Boolean,
    ) {
        repeat(1_000) {
            shadowOf(Looper.getMainLooper()).idle()
            announceNetwork(ApplicationProvider.getApplicationContext())
            if (done()) return
            Thread.sleep(10)
        }
        throw AssertionError("Waited too long for $what")
    }
}
