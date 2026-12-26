package app.kondis.recording

import android.location.Location
import java.time.Duration
import java.time.Instant
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

enum class RecordingMode { Idle, Recording, Paused, Saving, Saved, Error }

val RecordingMode.isActive: Boolean
    get() = this == RecordingMode.Recording || this == RecordingMode.Paused || this == RecordingMode.Saving

data class TrackPoint(
    val latitude: Double,
    val longitude: Double,
    val altitude: Double?,
    val recordedAt: Instant,
    val accuracyMeters: Float,
    /** GPS course over ground, only kept while moving fast enough for it to mean something. */
    val bearingDegrees: Float? = null,
)

data class RecordingState(
    val mode: RecordingMode = RecordingMode.Idle,
    val startedAt: Instant? = null,
    val elapsedSeconds: Long = 0,
    val distanceMeters: Double = 0.0,
    val points: List<TrackPoint> = emptyList(),
    val errorMessage: String? = null,
    val sport: String = "run",
    /** This phone's id for the recording's live activity, by which the server finds it again after a restart. */
    val liveSessionId: String? = null,
) {
    val hasLocation: Boolean get() = points.isNotEmpty()
}

fun Location.toTrackPoint() =
    TrackPoint(
        latitude = latitude,
        longitude = longitude,
        altitude = if (hasAltitude()) altitude else null,
        recordedAt = Instant.ofEpochMilli(time),
        accuracyMeters = accuracy,
        bearingDegrees = bearing.takeIf { hasBearing() && hasSpeed() && speed >= MIN_BEARING_SPEED },
    )

private const val MIN_BEARING_SPEED = 1.2f

fun distanceMeters(
    from: TrackPoint,
    to: TrackPoint,
): Double {
    val earthRadius = 6_371_000.0
    val latitudeDelta = Math.toRadians(to.latitude - from.latitude)
    val longitudeDelta = Math.toRadians(to.longitude - from.longitude)
    val a =
        sin(latitudeDelta / 2) * sin(latitudeDelta / 2) +
            cos(Math.toRadians(from.latitude)) * cos(Math.toRadians(to.latitude)) *
            sin(longitudeDelta / 2) * sin(longitudeDelta / 2)
    return earthRadius * 2 * atan2(sqrt(a), sqrt(1 - a))
}

/**
 * Direction of travel in degrees clockwise from north, or null when the track
 * cannot tell yet. Prefers the GPS course; otherwise uses the line from the
 * last point at least [minDistanceMeters] back, which smooths out jitter. The
 * two points must also be further apart than their combined accuracy, or a
 * phone lying still indoors would turn the map with every noisy fix.
 */
fun courseBearing(
    points: List<TrackPoint>,
    minDistanceMeters: Double = 8.0,
    maxLookback: Int = 30,
): Float? {
    val latest = points.lastOrNull() ?: return null
    latest.bearingDegrees?.let { return it }
    val oldest = maxOf(0, points.lastIndex - maxLookback)
    for (index in points.lastIndex - 1 downTo oldest) {
        val candidate = points[index]
        val noise = (candidate.accuracyMeters + latest.accuracyMeters).toDouble()
        if (distanceMeters(candidate, latest) >= maxOf(minDistanceMeters, noise)) {
            return initialBearing(candidate, latest)
        }
    }
    return null
}

fun initialBearing(
    from: TrackPoint,
    to: TrackPoint,
): Float {
    val fromLatitude = Math.toRadians(from.latitude)
    val toLatitude = Math.toRadians(to.latitude)
    val longitudeDelta = Math.toRadians(to.longitude - from.longitude)
    val y = sin(longitudeDelta) * cos(toLatitude)
    val x = cos(fromLatitude) * sin(toLatitude) - sin(fromLatitude) * cos(toLatitude) * cos(longitudeDelta)
    return ((Math.toDegrees(atan2(y, x)) + 360.0) % 360.0).toFloat()
}

/**
 * Average speed over roughly the last [windowSeconds] of the track. A single
 * one-second segment swings by a minute per kilometre on ordinary GPS noise.
 * The window uses straight-line distance, so a fix that jumps sideways and back
 * doesn't count twice; over ~15 s the shortcut through a bend is small.
 *
 * Null while standing still: when the window's endpoints are no further apart
 * than the GPS can tell, or the speed is slower than a stroll, the movement is
 * noise and a pace of hundreds of minutes per kilometre would mean nothing.
 */
fun RecordingState.recentSpeedMetersPerSecond(
    windowSeconds: Long = 15,
    now: Instant = Instant.now(),
): Double? {
    if (points.size < 2) return null
    val latest = points.last()
    // No fix for a while means the athlete has stopped; a stale pace would mislead.
    if (Duration.between(latest.recordedAt, now).seconds > windowSeconds) return null
    var index = points.lastIndex - 1
    while (index > 0 && Duration.between(points[index].recordedAt, latest.recordedAt).seconds < windowSeconds) index--
    val seconds = Duration.between(points[index].recordedAt, latest.recordedAt).toMillis() / 1_000.0
    if (seconds <= 0) return null
    val displacement = distanceMeters(points[index], latest)
    if (displacement <= maxOf(points[index].accuracyMeters, latest.accuracyMeters)) return null
    return (displacement / seconds).takeIf { it >= MIN_MOVING_SPEED }
}

/** About 33 min/km, well under a slow walk. */
private const val MIN_MOVING_SPEED = 0.5
