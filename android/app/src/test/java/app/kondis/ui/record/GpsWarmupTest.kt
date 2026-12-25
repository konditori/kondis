package app.kondis.ui.record

import android.Manifest
import android.app.Application
import android.location.Location
import android.location.LocationManager
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class GpsWarmupTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val locations = shadowOf(context.getSystemService(LocationManager::class.java))

    @Before
    fun setUp() {
        shadowOf(context).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
        locations.setProviderEnabled(LocationManager.GPS_PROVIDER, true)
        locations.setProviderEnabled(LocationManager.NETWORK_PROVIDER, true)
    }

    @Test
    fun `stopping ends every location request, and starting again renews them`() {
        val warmup = GpsWarmup(context)
        repeat(2) {
            warmup.start()
            warmup.start()
            assertEquals(1, requests(LocationManager.GPS_PROVIDER))
            assertEquals(1, requests(LocationManager.NETWORK_PROVIDER))

            warmup.stop()
            warmup.stop()
            assertEquals(0, requests(LocationManager.GPS_PROVIDER))
            assertEquals(0, requests(LocationManager.NETWORK_PROVIDER))
        }
    }

    @Test
    fun `the rough position is only looked for until GPS has a fix`() {
        val warmup = GpsWarmup(context)
        warmup.start()
        locate(LocationManager.NETWORK_PROVIDER, 57.0)
        assertEquals(57.0, warmup.approximateLocation.value?.latitude)
        assertNull(warmup.fix.value)

        locate(LocationManager.GPS_PROVIDER, 57.1)
        assertEquals(57.1, warmup.fix.value?.latitude)
        assertEquals(1, requests(LocationManager.GPS_PROVIDER))
        assertEquals(0, requests(LocationManager.NETWORK_PROVIDER))
    }

    @Test
    fun `the fix of an earlier warm-up only counts as a rough position`() {
        val warmup = GpsWarmup(context)
        warmup.start()
        locate(LocationManager.GPS_PROVIDER, 57.1)
        warmup.stop()
        assertEquals(57.1, warmup.fix.value?.latitude)

        warmup.start()
        assertNull(warmup.fix.value)
        assertEquals(57.1, warmup.approximateLocation.value?.latitude)
    }

    @Test
    @Config(sdk = [28])
    fun `turning location off and on is harmless on Android 9`() {
        val warmup = GpsWarmup(context)
        warmup.start()
        for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            locations.setProviderEnabled(provider, false)
            locations.setProviderEnabled(provider, true)
        }
        ShadowLooper.idleMainLooper()

        locate(LocationManager.GPS_PROVIDER, 57.1)
        assertEquals(57.1, warmup.fix.value?.latitude)
    }

    private fun requests(provider: String) = locations.getLocationRequests(provider).size

    private fun locate(
        provider: String,
        latitude: Double,
    ) {
        locations.simulateLocation(
            Location(provider).apply {
                this.latitude = latitude
                longitude = 11.9
                accuracy = 5f
                time = 1_000
                elapsedRealtimeNanos = 1_000
            },
        )
        ShadowLooper.idleMainLooper()
    }
}
