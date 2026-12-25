package app.kondis.ui.record

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Looper
import androidx.core.app.ActivityCompat
import androidx.core.location.LocationListenerCompat
import app.kondis.data.logFailure
import app.kondis.recording.TrackPoint
import app.kondis.recording.toTrackPoint
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Finds the athlete's position between [start] and [stop], so that a workout can begin with a GPS fix. */
class GpsWarmup(
    private val context: Context,
) {
    private val locationManager = context.getSystemService(LocationManager::class.java)
    private var running = false
    private val mutableFix = MutableStateFlow<TrackPoint?>(null)
    private val mutableApproximateLocation = MutableStateFlow<TrackPoint?>(null)

    val fix: StateFlow<TrackPoint?> = mutableFix.asStateFlow()

    /** A rough position from the network or the last known fix, to place the map before GPS has one. */
    val approximateLocation: StateFlow<TrackPoint?> = mutableApproximateLocation.asStateFlow()

    // Before Android 11 a plain LocationListener lambda crashes when a provider is turned on or off.
    private val approximateListener =
        LocationListenerCompat { location -> mutableApproximateLocation.value = location.toTrackPoint() }
    private val gpsListener =
        LocationListenerCompat { location ->
            // The first fix ends the need for a rough position.
            if (mutableFix.value == null) locationManager.removeUpdates(approximateListener)
            mutableFix.value = location.toTrackPoint()
        }

    fun start() {
        if (running) return
        if (
            ActivityCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        // Where an earlier warm-up ended may not be where the athlete is now.
        mutableFix.value = null
        try {
            locationManager.requestLocationUpdates(
                LocationManager.GPS_PROVIDER,
                1_000L,
                1f,
                gpsListener,
                Looper.getMainLooper(),
            )
            running = true
        } catch (error: IllegalArgumentException) {
            // The recording service will surface an actionable error if the user starts a workout.
            logFailure(TAG, "Could not warm up GPS", error)
        } catch (error: SecurityException) {
            // Permission may have been revoked between the check and this request.
            logFailure(TAG, "Could not warm up GPS", error)
        }
        startApproximateLocation()
    }

    /**
     * A first GPS fix can take a minute, longer indoors. Until then the map is
     * placed from the newest last known position and the network's estimate,
     * which usually arrives within a second.
     */
    private fun startApproximateLocation() {
        try {
            locationManager
                .getProviders(false)
                .mapNotNull { locationManager.getLastKnownLocation(it) }
                .maxByOrNull { it.elapsedRealtimeNanos }
                ?.let { mutableApproximateLocation.value = it.toTrackPoint() }
            val provider =
                listOf(FUSED_PROVIDER, LocationManager.NETWORK_PROVIDER)
                    .firstOrNull { it in locationManager.getProviders(true) }
                    ?: return
            locationManager.requestLocationUpdates(
                provider,
                1_000L,
                0f,
                approximateListener,
                Looper.getMainLooper(),
            )
        } catch (error: IllegalArgumentException) {
            logFailure(TAG, "Could not find an approximate location", error)
        } catch (error: SecurityException) {
            logFailure(TAG, "Could not find an approximate location", error)
        }
    }

    /** Can be called at any time, also when nothing runs. */
    fun stop() {
        // The network estimate can be running even when the GPS request failed.
        locationManager.removeUpdates(approximateListener)
        locationManager.removeUpdates(gpsListener)
        running = false
    }
}

private const val TAG = "KondisRecording"

/** LocationManager.FUSED_PROVIDER, which exists from API 31. Older phones fall back to the network provider. */
private const val FUSED_PROVIDER = "fused"
