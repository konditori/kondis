package app.kondis.recording

import kotlin.math.cos

/**
 * The route the live map draws while recording, as on iOS. A long recording has thousands of points and gets a new
 * one every second, so only the latest are drawn as recorded; older ones settle into [settled], lines with far fewer
 * points that change only now and then. The saved activity uses the recorded points.
 */
class LiveRoute {
    private val pieces = mutableListOf<MutableList<TrackPoint>>()
    private var settledCount = 0
    private var first: TrackPoint? = null

    /**
     * The older part of the route, simplified. Only the last piece still grows, so a very long one never has to be
     * drawn again as a whole. Each piece starts where the one before it ends.
     */
    val settled: List<List<TrackPoint>> get() = pieces

    /** The index of the recorded point from which the route is drawn as recorded. */
    var recentStart = 0
        private set

    /**
     * Brings the route up to [points], the recording so far: usually a few more than last time, or others when a new
     * recording has begun. Returns the first piece of [settled] that changed, or null when none did.
     */
    fun update(points: List<TrackPoint>): Int? {
        var changed: Int? = null
        if (points.size < settledCount || points.firstOrNull() != first) {
            if (settledCount > 0) changed = 0
            pieces.clear()
            settledCount = 0
            first = points.firstOrNull()
        }
        while (points.size - settledCount > RECENT_COUNT + SETTLE_COUNT) {
            val piece = settle(points)
            changed = minOf(changed ?: piece, piece)
        }
        // The map takes in each line at its own pace, so for a while the recent part also covers what just settled.
        // Dropped at once, those points would be missing until the settled line shows them.
        recentStart =
            if (points.size - settledCount < RECENT_COUNT + OVERLAP_COUNT) {
                (settledCount - SETTLE_COUNT).coerceAtLeast(0)
            } else {
                settledCount
            }
        return changed
    }

    /** Settles the next [SETTLE_COUNT] of [points]. Returns the piece they went to. */
    private fun settle(points: List<TrackPoint>): Int {
        // The last settled point is also the first of the recent part, so the two lines meet.
        val line = simplifiedLine(points.subList(settledCount, settledCount + SETTLE_COUNT + 1), TOLERANCE_METERS)
        settledCount += SETTLE_COUNT
        val piece = pieces.lastOrNull()
        if (piece == null || piece.size >= PIECE_COUNT) {
            pieces += line.toMutableList()
        } else {
            piece += line.drop(1)
        }
        return pieces.lastIndex
    }

    companion object {
        /** At least this many of the latest points are drawn as recorded. */
        const val RECENT_COUNT = 60

        /** This many points settle at a time. */
        const val SETTLE_COUNT = 100

        /** For this many points after some settled, both lines show them. */
        const val OVERLAP_COUNT = 10

        /** A settled piece with this many points, about two hours of a run, is full. */
        const val PIECE_COUNT = 1_000

        /**
         * How far a settled line may be from a point it leaves out, well within the drawn line's width at the zoom
         * the map follows with.
         */
        const val TOLERANCE_METERS = 1.0
    }
}

/**
 * [points] without those closer than [tolerance] metres to the line through the ones that are left (Douglas-Peucker).
 * Keeps the first and the last.
 */
internal fun simplifiedLine(
    points: List<TrackPoint>,
    tolerance: Double,
): List<TrackPoint> {
    if (points.size <= 2) return points.toList()
    // Over a short stretch the earth is flat enough to measure in metres from its first point.
    val metersPerDegree = 6_371_000.0 * Math.PI / 180
    val longitudeScale = metersPerDegree * cos(Math.toRadians(points[0].latitude))
    val x =
        DoubleArray(points.size) {
            val turn = points[it].longitude - points[0].longitude
            // The short way round, for a route across the date line.
            longitudeScale *
                when {
                    turn > 180 -> turn - 360
                    turn < -180 -> turn + 360
                    else -> turn
                }
        }
    val y = DoubleArray(points.size) { (points[it].latitude - points[0].latitude) * metersPerDegree }
    val kept = BooleanArray(points.size)
    kept[0] = true
    kept[points.lastIndex] = true

    fun split(
        start: Int,
        end: Int,
    ) {
        var farthest = start
        var distance = tolerance * tolerance
        for (index in start + 1 until end) {
            val candidate = squaredDistanceToSegment(x[index], y[index], x[start], y[start], x[end], y[end])
            if (candidate > distance) {
                farthest = index
                distance = candidate
            }
        }
        if (farthest > start) {
            kept[farthest] = true
            split(start, farthest)
            split(farthest, end)
        }
    }
    split(0, points.lastIndex)
    return points.filterIndexed { index, _ -> kept[index] }
}

/** Squared, which is all a comparison needs, so that a long recording opens without a square root for every point. */
private fun squaredDistanceToSegment(
    x: Double,
    y: Double,
    startX: Double,
    startY: Double,
    endX: Double,
    endY: Double,
): Double {
    val dx = endX - startX
    val dy = endY - startY
    val length = dx * dx + dy * dy
    val along = if (length > 0) (((x - startX) * dx + (y - startY) * dy) / length).coerceIn(0.0, 1.0) else 0.0
    val gapX = x - startX - along * dx
    val gapY = y - startY - along * dy
    return gapX * gapX + gapY * gapY
}
