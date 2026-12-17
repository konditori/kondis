package app.kondis.location

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.CancellationSignal
import android.os.SystemClock
import androidx.annotation.RequiresPermission
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import app.kondis.data.logFailure
import app.kondis.model.Coordinates
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume

/**
 * One position for the phone, for activities that need where they were done but not a route, such as a strength
 * workout. Uses the platform's LocationManager, as recording does, so the app needs no Play Services.
 */
@Singleton
class DeviceLocation
    @Inject
    constructor(
        @param:ApplicationContext private val context: Context,
    ) {
        private val manager = context.getSystemService(LocationManager::class.java)

        /** Whether the app may read the position at all, precisely or approximately. */
        fun permitted(): Boolean = granted(Manifest.permission.ACCESS_FINE_LOCATION) || coarse()

        /**
         * A recent, accurate last known position when the phone has one; otherwise a fresh fix from whichever
         * provider answers first, within [timeoutMillis]. Null without permission, with location off, or when no fix
         * arrives in time: the caller tries again later.
         */
        suspend fun current(timeoutMillis: Long = FIX_TIMEOUT_MILLIS): Coordinates? {
            if (!permitted() || !LocationManagerCompat.isLocationEnabled(manager)) return null
            return try {
                (recentLastKnown() ?: fresh(timeoutMillis))?.let { Coordinates(it.latitude, it.longitude) }
            } catch (error: SecurityException) {
                // The permission was revoked between the check and the request.
                logFailure(TAG, "Could not read the position", error)
                null
            } catch (error: IllegalArgumentException) {
                logFailure(TAG, "Could not read the position", error)
                null
            }
        }

        @RequiresPermission(
            anyOf = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION],
        )
        private fun recentLastKnown(): Location? =
            manager
                .getProviders(true)
                .filterNot { it == LocationManager.GPS_PROVIDER && coarse() }
                .mapNotNull { manager.getLastKnownLocation(it) }
                .filter { it.ageMillis() <= LAST_KNOWN_MAX_AGE_MILLIS && it.accurateWithin(LAST_KNOWN_MAX_ERROR_M) }
                .maxByOrNull { it.elapsedRealtimeNanos }

        /**
         * Asks each usable provider for one fix and keeps the first good enough one. A gym is often indoors, where
         * GPS may never answer but the network does, so they race instead of GPS going first.
         */
        @RequiresPermission(
            anyOf = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION],
        )
        private suspend fun fresh(timeoutMillis: Long): Location? {
            val providers = providers()
            if (providers.isEmpty()) return null
            return withTimeoutOrNull(timeoutMillis) {
                channelFlow {
                    providers.forEach { provider -> launch { single(provider)?.let { send(it) } } }
                }.firstOrNull { it.accurateWithin(FIX_MAX_ERROR_M) }
            }
        }

        private fun providers(): List<String> {
            val enabled = manager.getProviders(true)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && LocationManager.FUSED_PROVIDER in enabled) {
                return listOf(LocationManager.FUSED_PROVIDER)
            }
            return buildList {
                if (LocationManager.NETWORK_PROVIDER in enabled) add(LocationManager.NETWORK_PROVIDER)
                // GPS needs precise location; with approximate only, asking it throws.
                if (LocationManager.GPS_PROVIDER in enabled && !coarse()) add(LocationManager.GPS_PROVIDER)
            }
        }

        /**
         * One fix from [provider]: LocationManager.getCurrentLocation from API 30, and on older phones the compat
         * library's single update request, which it also gives up on after 30 seconds. Null when none comes.
         */
        @RequiresPermission(
            anyOf = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION],
        )
        private suspend fun single(provider: String): Location? =
            suspendCancellableCoroutine { continuation ->
                val signal = CancellationSignal()
                continuation.invokeOnCancellation { signal.cancel() }
                LocationManagerCompat.getCurrentLocation(
                    manager,
                    provider,
                    signal,
                    ContextCompat.getMainExecutor(context),
                ) { location -> if (continuation.isActive) continuation.resume(location) }
            }

        /** Approximate location only: the user turned off Precise Location, or granted the coarse permission alone. */
        private fun coarse(): Boolean =
            !granted(Manifest.permission.ACCESS_FINE_LOCATION) && granted(Manifest.permission.ACCESS_COARSE_LOCATION)

        private fun granted(permission: String) =
            ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    }

private fun Location.ageMillis(): Long = (SystemClock.elapsedRealtimeNanos() - elapsedRealtimeNanos) / 1_000_000

private fun Location.accurateWithin(metres: Float): Boolean = !hasAccuracy() || accuracy <= metres

/** How long a fix may take. GPS indoors can take longer, and the workout screen tries again later. */
private const val FIX_TIMEOUT_MILLIS = 30_000L

/** A last known position this recent and this accurate is as good as a new fix, and costs no battery. */
private const val LAST_KNOWN_MAX_AGE_MILLIS = 2 * 60_000L
private const val LAST_KNOWN_MAX_ERROR_M = 100f

/** A fix less accurate than this, a cell tower's guess say, does not say which gym it was. */
private const val FIX_MAX_ERROR_M = 1_000f

private const val TAG = "KondisLocation"
