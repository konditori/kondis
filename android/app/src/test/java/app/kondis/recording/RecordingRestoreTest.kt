package app.kondis.recording

import android.Manifest
import android.content.ComponentName
import android.location.LocationManager
import androidx.test.core.app.ApplicationProvider
import androidx.work.impl.WorkManagerImpl
import app.kondis.KondisApplication
import app.kondis.MainActivity
import app.kondis.data.FakeAndroidKeyStore
import app.kondis.di.AppModule
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Instant

/** The app opened again after a force stop or a reboot, after which Android does not restart the service itself. */
@RunWith(RobolectricTestRunner::class)
@Config(application = KondisApplication::class, sdk = [35])
class RecordingRestoreTest {
    private val app = ApplicationProvider.getApplicationContext<KondisApplication>()

    @Before
    fun setUp() {
        FakeAndroidKeyStore.install()
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
    }

    /** WorkManager is one per process, which here runs more than one app. */
    @After
    fun tearDown() = WorkManagerImpl.setDelegate(null)

    @Test
    fun `opening the app goes on with a recording that was running`() {
        checkpoint(RecordingMode.Recording)

        openApp()

        val intent = shadowOf(app).nextStartedService
        assertEquals(ComponentName(app, RecordingService::class.java), intent.component)
        val service =
            Robolectric
                .buildService(RecordingService::class.java, intent)
                .create()
                .startCommand(0, 1)
                .get()
        assertNotNull(shadowOf(service).lastForegroundNotification)
        val locations = shadowOf(app.getSystemService(LocationManager::class.java))
        assertEquals(1, locations.getLegacyLocationRequests(LocationManager.GPS_PROVIDER).size)
    }

    @Test
    fun `opening the app leaves a paused recording paused`() {
        checkpoint(RecordingMode.Paused)

        openApp()

        assertNull(shadowOf(app).nextStartedService)
    }

    private fun openApp() {
        val _ = Robolectric.buildActivity(MainActivity::class.java).create().start()
    }

    private fun checkpoint(mode: RecordingMode) {
        val store = RecordingStore(app, AppModule.provideJson())
        store.save(RecordingState(mode, startedAt = Instant.now()), Instant.now(), 0)
        store.awaitWrites()
    }
}
