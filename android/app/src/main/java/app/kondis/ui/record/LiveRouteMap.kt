package app.kondis.ui.record

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.view.Gravity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.createBitmap
import androidx.core.graphics.toColorInt
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.kondis.recording.LiveRoute
import app.kondis.recording.TrackPoint
import app.kondis.recording.distanceMeters
import app.kondis.ui.components.ROUTE_COLOR
import app.kondis.ui.theme.Kondis
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withContext
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.gestures.MoveGestureDetector
import org.maplibre.android.location.LocationIndicatorLayer
import org.maplibre.android.location.LocationPropertyFactory
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapLibreMapOptions
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point
import kotlin.math.abs
import kotlin.math.exp

/** Camera mode for the live map, shared with the controls drawn over it. */
@Stable
class LiveMapState {
    /** The camera tracks the athlete. Panning by hand turns this off until re-centred. */
    var following by mutableStateOf(true)

    /** Direction of travel points up. Off means north up. */
    var headingUp by mutableStateOf(true)

    /** Current map rotation in degrees, for the compass. */
    var orientation by mutableFloatStateOf(0f)
        internal set
}

/** About the old raster map's zoom 17; vector zoom levels count 512-pixel tiles. */
private const val FOLLOW_ZOOM = 16.0

/** Ignore heading changes smaller than this so the map doesn't wobble on GPS noise. */
private const val HEADING_DEADBAND_DEGREES = 4f

/** How quickly the focal point settles when the panel or the mode changes. */
private const val SETTLE_MILLIS = 420.0

/** The arrow and the map turn to a new heading over about a second, never faster than this. */
private const val TURN_MILLIS = 1_000.0
private const val MAX_TURN_DEGREES_PER_SECOND = 120.0

/** Bounds on how long the marker takes to travel from one fix to the next. */
private const val MIN_GLIDE_MILLIS = 250L
private const val MAX_GLIDE_MILLIS = 2_000L

private const val RECENTER_MILLIS = 650L

private const val STYLE_ASSET = "map/liberty.json"

/**
 * Live recording map, drawn as vector tiles so labels stay upright when it turns.
 *
 * The marker glides from fix to fix at the pace they arrive, and the camera, the marker
 * and the tip of the route are all placed from that one glide on every frame. Nothing is
 * ever placed ahead and pulled back, which is what made the old map lurch.
 */
@Composable
fun LiveRouteMap(
    points: List<TrackPoint>,
    location: TrackPoint?,
    approximateLocation: TrackPoint?,
    heading: Float?,
    moving: Boolean,
    state: LiveMapState,
    obscuredBottom: Dp,
    modifier: Modifier = Modifier,
) {
    val palette = if (Kondis.colors.isDark) DarkMapPalette else LightMapPalette
    // Previews and Robolectric can't load the native renderer; show the bare ground instead.
    if (LocalInspectionMode.current) {
        Box(modifier.background(Color(palette.ground.toColorInt())))
        return
    }
    val context = LocalContext.current
    val density = LocalDensity.current
    val obscuredBottomPx = with(density) { obscuredBottom.toPx() }
    val holder =
        remember {
            LiveMapHolder(
                context = context,
                density = density.density,
                onUserPan = { state.following = false },
                onOrientation = { state.orientation = it },
            )
        }
    val lifecycle = LocalLifecycleOwner.current.lifecycle

    DisposableEffect(lifecycle) {
        val observer =
            LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_START -> holder.start()
                    Lifecycle.Event.ON_RESUME -> holder.resume()
                    Lifecycle.Event.ON_PAUSE -> holder.pause()
                    Lifecycle.Event.ON_STOP -> holder.stop()
                    else -> Unit
                }
            }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            holder.destroy()
        }
    }

    LaunchedEffect(palette) {
        val base =
            withContext(Dispatchers.IO) {
                context.assets
                    .open(STYLE_ASSET)
                    .bufferedReader()
                    .use { it.readText() }
            }
        val style = withContext(Dispatchers.Default) { themedMapStyle(base, palette) }
        holder.loadStyle(style, palette)
    }

    // Keep the last accepted heading so small wobbles and stops don't rotate the map. Standing
    // still, the course is read off fixes scattered round one spot, so it is not trusted at all.
    var stableHeading by remember { mutableStateOf<Float?>(null) }
    LaunchedEffect(heading, moving) {
        val current = stableHeading
        val accept = moving || current == null
        if (accept && heading != null &&
            (current == null || abs(shortestTurn(current, heading)) >= HEADING_DEADBAND_DEGREES)
        ) {
            stableHeading = heading
        }
    }

    AndroidView(factory = { holder.view }, modifier = modifier)

    SideEffect {
        holder.setRoute(points)
        // Until GPS has a fix, the network's rough position keeps the map off the world view.
        holder.setFix(location ?: approximateLocation, approximate = location == null, moving = moving)
        holder.setHeading(if (location == null) null else stableHeading)
        holder.setMode(following = state.following, headingUp = state.headingUp)
        holder.setObscuredBottom(obscuredBottomPx)
    }

    // Runs frames only while something is still settling, so a still map costs nothing.
    LaunchedEffect(holder) {
        for (wake in holder.wakeups) {
            do {
                val now = withFrameNanos { it }
            } while (holder.frame(now))
        }
    }
}

/** Signed smallest rotation from [from] to [to], in degrees within -180..180. */
internal fun shortestTurn(
    from: Float,
    to: Float,
): Float {
    val delta = ((to - from) % 360f + 540f) % 360f - 180f
    return delta
}

/** Where the marker is between the fix it left and the fix it is heading for, [progress] from 0 to 1. */
internal fun glide(
    from: LatLng,
    to: LatLng,
    progress: Double,
): LatLng {
    val t = progress.coerceIn(0.0, 1.0)
    return LatLng(
        from.latitude + (to.latitude - from.latitude) * t,
        from.longitude + (to.longitude - from.longitude) * t,
    )
}

/** Fraction of the remaining distance to close after [elapsedMillis], for a settle that eases out. */
internal fun settleFraction(
    elapsedMillis: Double,
    settleMillis: Double = SETTLE_MILLIS,
): Double = 1.0 - exp(-elapsedMillis / settleMillis * 3.0)

/**
 * One frame's turn from [current] towards [target]: eases out over about a second, and never
 * faster than a steady swing, so a sudden new heading doesn't whip the map round.
 */
internal fun turnToward(
    current: Float,
    target: Float,
    elapsedMillis: Double,
): Float {
    val turn = shortestTurn(current, target)
    if (abs(turn) <= 0.05f) return target
    val eased = turn * settleFraction(elapsedMillis, TURN_MILLIS)
    val limit = MAX_TURN_DEGREES_PER_SECOND * elapsedMillis / 1_000
    return current + eased.coerceIn(-limit, limit).toFloat()
}

/**
 * How far up the screen the athlete sits. Heading-up puts them lower in the visible area so
 * more of the road ahead shows; north-up centres them. Returned as the camera's bottom padding.
 */
internal fun focusPadding(
    height: Float,
    obscured: Float,
    headingUp: Boolean,
): Float {
    val visible = (height - obscured).coerceAtLeast(height / 3)
    val focusY = if (headingUp) visible * 0.68f else visible * 0.5f
    return (height - 2 * focusY).coerceAtLeast(0f)
}

/**
 * Sends the route to the map as a few lines, and each of them again only when it changed: [draw] gets the latest
 * points, or a settled piece of the route by its index. The whole recording would be thousands of points every second.
 */
internal class LiveRouteLines(
    private val draw: (piece: Int?, points: List<TrackPoint>) -> Unit,
) {
    private val route = LiveRoute()
    private var drawnPoints: List<TrackPoint>? = null
    private var drawnSize = 0
    private var drawnPieces = 0

    /** Draws the first [size] of [points], all of them or all but the one the marker is gliding to. */
    fun update(
        points: List<TrackPoint>,
        size: Int,
    ) {
        if (points === drawnPoints && size == drawnSize) return
        route.update(points)?.let { drawPieces(from = it) }
        draw(null, points.subList(route.recentStart, size))
        drawnPoints = points
        drawnSize = size
    }

    /** The map has a new style, without any of the lines. */
    fun clear() {
        drawnPoints = null
        drawnPieces = 0
        drawPieces(from = 0)
    }

    private fun drawPieces(from: Int) {
        val pieces = route.settled
        for (index in from until pieces.size) draw(index, pieces[index])
        // Left from an earlier recording.
        for (index in pieces.size until drawnPieces) draw(index, emptyList())
        drawnPieces = pieces.size
    }
}

private class LiveMapHolder(
    context: Context,
    private val density: Float,
    private val onUserPan: () -> Unit,
    private val onOrientation: (Float) -> Unit,
) {
    val wakeups = Channel<Unit>(Channel.CONFLATED)

    val view: MapView =
        run {
            MapLibre.getInstance(context)
            val options =
                MapLibreMapOptions
                    .createFromAttributes(context)
                    .textureMode(true)
                    .logoEnabled(false)
                    .compassEnabled(false)
                    .rotateGesturesEnabled(false)
                    .tiltGesturesEnabled(false)
                    .attributionEnabled(true)
                    .attributionGravity(Gravity.BOTTOM or Gravity.START)
                    .minZoomPreference(3.0)
                    .maxZoomPreference(19.0)
            MapView(context, options).apply { onCreate(null) }
        }

    private var map: MapLibreMap? = null
    private var style: Style? = null
    private var stylePalette: MapPalette = LightMapPalette

    // Inputs, as last set from composition.
    private var routePoints: List<TrackPoint> = emptyList()
    private val routeLines = LiveRouteLines(::drawRouteLine)
    private var fix: TrackPoint? = null
    private var approximate = false
    private var heading: Float? = null
    private var following = true
    private var headingUp = true
    private var obscuredBottom = 0f

    // The glide: the marker travels from [glideFrom] to [glideTo] over [glideMillis].
    private var glideFrom: LatLng? = null
    private var glideTo: LatLng? = null
    private var glideStartNanos = 0L
    private var glideMillis = 1_000L
    private var lastFixNanos = 0L
    private var marker: LatLng? = null

    // Values that ease towards their targets frame by frame.
    private var arrowBearing: Float? = null
    private var cameraBearing = 0f

    /** The map is turning in step with the arrow, rather than catching up after a switch of mode. */
    private var cameraLocked = false
    private var bottomPadding = Float.NaN
    private var recenterFrom: LatLng? = null
    private var recenterStartNanos = 0L
    private var lastFrameNanos = 0L
    private var positioned = false

    init {
        view.getMapAsync { map ->
            this.map = map
            map.addOnMoveListener(
                object : MapLibreMap.OnMoveListener {
                    override fun onMoveBegin(detector: MoveGestureDetector) {
                        // One-finger drags pan; pinches only zoom, so following stays on.
                        if (detector.pointersCount > 1) return
                        recenterFrom = null
                        onUserPan()
                    }

                    override fun onMove(detector: MoveGestureDetector) = Unit

                    override fun onMoveEnd(detector: MoveGestureDetector) = Unit
                },
            )
            pendingStyle?.let { (json, palette) -> applyStyle(map, json, palette) }
        }
    }

    private var pendingStyle: Pair<String, MapPalette>? = null

    fun loadStyle(
        json: String,
        palette: MapPalette,
    ) {
        val map = map
        if (map == null) {
            pendingStyle = json to palette
        } else {
            applyStyle(map, json, palette)
        }
    }

    private fun applyStyle(
        map: MapLibreMap,
        json: String,
        palette: MapPalette,
    ) {
        pendingStyle = null
        style = null
        map.setStyle(Style.Builder().fromJson(json)) { loaded ->
            // Orange is the athlete's colour; the attribution button stays neutral.
            map.uiSettings.setAttributionTintColor(palette.labelMuted.toColorInt())
            addRouteAndMarker(loaded, palette)
            style = loaded
            stylePalette = palette
            routeLines.clear()
            wake()
        }
    }

    private fun addRouteAndMarker(
        style: Style,
        palette: MapPalette,
    ) {
        style.addSource(GeoJsonSource(ROUTE_SOURCE))
        style.addSource(GeoJsonSource(HEAD_SOURCE))
        for (source in listOf(ROUTE_SOURCE, HEAD_SOURCE)) style.addLayer(casingLine(source, palette))
        for (source in listOf(ROUTE_SOURCE, HEAD_SOURCE)) style.addLayer(colorLine(source, palette))
        style.addImage(IMAGE_HALO, markerHalo(density, dark = palette == DarkMapPalette))
        style.addImage(IMAGE_ARROW, markerArrow(density))
        style.addImage(IMAGE_DOT, markerDot(density, MARKER_ORANGE))
        style.addImage(IMAGE_APPROXIMATE, markerDot(density, MARKER_GREY))
        style.addImage(IMAGE_NONE, createBitmap(1, 1))
        style.addLayer(
            LocationIndicatorLayer(MARKER_LAYER).withProperties(
                LocationPropertyFactory.shadowImage(IMAGE_HALO),
                LocationPropertyFactory.topImage(IMAGE_NONE),
                LocationPropertyFactory.bearingImage(IMAGE_NONE),
                LocationPropertyFactory.accuracyRadius(0f),
                LocationPropertyFactory.accuracyRadiusColor(ACCURACY_FILL),
                LocationPropertyFactory.accuracyRadiusBorderColor(ACCURACY_EDGE),
                LocationPropertyFactory.visibility(Property.NONE),
            ),
        )
    }

    private fun casingLine(
        source: String,
        palette: MapPalette,
    ): LineLayer {
        val color = palette.ground.toColorInt().takeIf { palette == DarkMapPalette } ?: android.graphics.Color.WHITE
        return routeLine("$source-casing", source, color, 9f)
    }

    private fun colorLine(
        source: String,
        palette: MapPalette,
    ) = routeLine("$source-line", source, routeColor(palette), 5f)

    private fun routeLine(
        id: String,
        source: String,
        color: Int,
        width: Float,
    ) = LineLayer(id, source).withProperties(
        PropertyFactory.lineColor(color),
        PropertyFactory.lineWidth(width),
        PropertyFactory.lineCap(Property.LINE_CAP_ROUND),
        PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
    )

    fun setRoute(points: List<TrackPoint>) {
        if (points === routePoints) return
        routePoints = points
        wake()
    }

    /**
     * A new position to glide to. Standing still, each fix lands somewhere inside its accuracy
     * circle; following those makes the map wobble, so the marker waits until a fix leaves it.
     */
    fun setFix(
        point: TrackPoint?,
        approximate: Boolean,
        moving: Boolean,
    ) {
        if (point == null || point == fix) return
        val anchor = fix
        // The first GPS fix after the network's estimate always moves the marker.
        val sameSource = approximate == this.approximate
        this.approximate = approximate
        if (sameSource && !moving && anchor != null && distanceMeters(anchor, point) <= point.accuracyMeters) {
            wake()
            return
        }
        fix = point
        val target = LatLng(point.latitude, point.longitude)
        val now = System.nanoTime()
        val sinceLast = if (lastFixNanos == 0L) 1_000L else (now - lastFixNanos) / 1_000_000
        lastFixNanos = now
        glideFrom = marker ?: target
        glideTo = target
        glideStartNanos = now
        glideMillis = sinceLast.coerceIn(MIN_GLIDE_MILLIS, MAX_GLIDE_MILLIS)
        wake()
    }

    fun setHeading(bearing: Float?) {
        if (bearing == heading) return
        heading = bearing
        wake()
    }

    fun setMode(
        following: Boolean,
        headingUp: Boolean,
    ) {
        if (following == this.following && headingUp == this.headingUp) return
        if (following && !this.following) {
            // Glide the camera back to the athlete rather than jumping.
            recenterFrom = map?.cameraPosition?.target
            recenterStartNanos = System.nanoTime()
        }
        this.following = following
        this.headingUp = headingUp
        cameraLocked = false
        wake()
    }

    fun setObscuredBottom(pixels: Float) {
        if (pixels == obscuredBottom) return
        obscuredBottom = pixels
        view.getMapAsync { it.uiSettings.setAttributionMargins(margin(8), 0, 0, pixels.toInt() + margin(6)) }
        wake()
    }

    private fun margin(dp: Int) = (dp * density).toInt()

    private fun wake() {
        wakeups.trySend(Unit)
    }

    /** Draws one frame of the glide. Returns whether anything is still moving. */
    fun frame(nowNanos: Long): Boolean {
        val map = map ?: return false
        val style = style ?: return false
        val elapsed = if (lastFrameNanos == 0L) 16.0 else ((nowNanos - lastFrameNanos) / 1e6).coerceIn(0.0, 100.0)
        lastFrameNanos = nowNanos
        val ease = settleFraction(elapsed)
        var busy = false

        // The route up to the fix the marker left; drawRouteHead joins it to the marker.
        routeLines.update(routePoints, committedRouteSize())

        // The marker's position along its glide.
        val from = glideFrom
        val to = glideTo
        if (from != null && to != null) {
            val progress = ((nowNanos - glideStartNanos) / 1e6) / glideMillis
            marker = glide(from, to, progress)
            if (progress < 1.0) busy = true
        }
        val position = marker ?: return false
        // Before layout there is no height to place the athlete in; try again next frame.
        if (view.height == 0) return true

        // The arrow turns to the heading over a few hundred milliseconds instead of snapping.
        val targetBearing = heading
        val arrow = targetBearing?.let { turnToward(arrowBearing ?: it, it, elapsed) } ?: arrowBearing
        if (arrow != targetBearing && targetBearing != null) busy = true
        arrowBearing = arrow

        // The map turns with the arrow in heading-up, and back to north in north-up. While the
        // person looks around by hand it holds still, apart from a switch to north-up.
        if (!following && positioned) cameraBearing = map.cameraPosition.bearing.toFloat()
        val desiredBearing =
            when {
                !headingUp -> 0f
                following -> arrow ?: cameraBearing
                else -> cameraBearing
            }
        // In heading-up the arrow has already eased, so once the map has caught up after a
        // switch of mode it simply turns with the arrow.
        cameraBearing = if (cameraLocked) desiredBearing else turnToward(cameraBearing, desiredBearing, elapsed)
        cameraLocked = headingUp && following && cameraBearing == desiredBearing
        if (cameraBearing != desiredBearing) busy = true

        val height = view.height.toFloat()
        val desiredPadding = focusPadding(height, obscuredBottom, headingUp)
        bottomPadding =
            if (bottomPadding.isNaN() || abs(desiredPadding - bottomPadding) < 0.5f) {
                desiredPadding
            } else {
                busy = true
                bottomPadding + (desiredPadding - bottomPadding) * ease.toFloat()
            }

        if (!positioned) {
            map.moveCamera(CameraUpdateFactory.newCameraPosition(camera(position, FOLLOW_ZOOM)))
            positioned = true
        } else if (following) {
            map.moveCamera(CameraUpdateFactory.newCameraPosition(camera(recentered(position, nowNanos), null)))
            if (recenterFrom != null) busy = true
        } else if (abs(shortestTurn(map.cameraPosition.bearing.toFloat(), cameraBearing)) > 0.01f) {
            map.moveCamera(CameraUpdateFactory.bearingTo(cameraBearing.toDouble()))
        }
        // Pinches and double taps zoom around the athlete while following, so the marker stays put.
        map.uiSettings.focalPoint = if (following) map.projection.toScreenLocation(position) else null
        onOrientation(-cameraBearing)

        drawMarker(style, position, arrow)
        drawRouteHead(position)
        return busy
    }

    private fun camera(
        target: LatLng,
        zoom: Double?,
    ): CameraPosition =
        CameraPosition
            .Builder()
            .target(target)
            .bearing(cameraBearing.toDouble())
            .padding(0.0, 0.0, 0.0, bottomPadding.toDouble())
            .apply { if (zoom != null) zoom(zoom) }
            .build()

    /** After "follow me", eases the camera from where the person left it back onto the marker. */
    private fun recentered(
        position: LatLng,
        nowNanos: Long,
    ): LatLng {
        val start = recenterFrom ?: return position
        val t = ((nowNanos - recenterStartNanos) / 1e6 / RECENTER_MILLIS).coerceIn(0.0, 1.0)
        if (t >= 1.0) recenterFrom = null
        val eased = 1 - (1 - t) * (1 - t) * (1 - t)
        return glide(start, position, eased)
    }

    /** One of [routeLines]: the latest part of the route, or a settled [piece] of it. */
    private fun drawRouteLine(
        piece: Int?,
        points: List<TrackPoint>,
    ) {
        val style = style ?: return
        val id = if (piece == null) ROUTE_SOURCE else "$ROUTE_SOURCE-$piece"
        val source =
            style.getSourceAs<GeoJsonSource>(id) ?: GeoJsonSource(id).also {
                style.addSource(it)
                // All casings stay below all lines, so no casing covers the line it meets.
                style.addLayerBelow(casingLine(id, stylePalette), "$ROUTE_SOURCE-casing")
                style.addLayerBelow(colorLine(id, stylePalette), "$ROUTE_SOURCE-line")
            }
        source.setGeoJson(LineString.fromLngLats(points.map { Point.fromLngLat(it.longitude, it.latitude) }))
    }

    /** The marker is gliding towards the newest point, so the line stops one short and the head follows it. */
    private fun committedRouteSize(): Int {
        val points = routePoints
        val last = points.lastOrNull() ?: return 0
        val gliding = glideTo?.let { it.latitude == last.latitude && it.longitude == last.longitude } == true
        return if (gliding) points.size - 1 else points.size
    }

    private fun drawRouteHead(position: LatLng) {
        val style = style ?: return
        val source = style.getSourceAs<GeoJsonSource>(HEAD_SOURCE) ?: return
        val points = routePoints
        val committed = committedRouteSize()
        if (committed == 0 || committed == points.size) {
            source.setGeoJson(FeatureCollection.fromFeatures(emptyList()))
            return
        }
        val tail = points[committed - 1]
        source.setGeoJson(
            LineString.fromLngLats(
                listOf(
                    Point.fromLngLat(tail.longitude, tail.latitude),
                    Point.fromLngLat(position.longitude, position.latitude),
                ),
            ),
        )
    }

    private fun drawMarker(
        style: Style,
        position: LatLng,
        bearing: Float?,
    ) {
        val layer = style.getLayerAs<LocationIndicatorLayer>(MARKER_LAYER) ?: return
        val showArrow = bearing != null && !approximate
        val top =
            when {
                approximate -> IMAGE_APPROXIMATE
                showArrow -> IMAGE_NONE
                else -> IMAGE_DOT
            }
        layer.setProperties(
            LocationPropertyFactory.visibility(Property.VISIBLE),
            LocationPropertyFactory.location(arrayOf(position.latitude, position.longitude, 0.0)),
            LocationPropertyFactory.bearing((bearing ?: 0f).toDouble()),
            LocationPropertyFactory.bearingImage(if (showArrow) IMAGE_ARROW else IMAGE_NONE),
            LocationPropertyFactory.topImage(top),
            LocationPropertyFactory.accuracyRadius(if (approximate) (fix?.accuracyMeters ?: 0f) else 0f),
        )
    }

    // MapView's lifecycle calls must pair up; leaving the screen while resumed skips ON_PAUSE and ON_STOP.
    private var started = false
    private var resumed = false

    fun start() {
        if (!started) view.onStart()
        started = true
    }

    fun resume() {
        if (!resumed) view.onResume()
        resumed = true
    }

    fun pause() {
        if (resumed) view.onPause()
        resumed = false
    }

    fun stop() {
        if (started) view.onStop()
        started = false
    }

    fun destroy() {
        wakeups.close()
        pause()
        stop()
        view.onDestroy()
    }

    private companion object {
        const val ROUTE_SOURCE = "kondis-route"
        const val HEAD_SOURCE = "kondis-route-head"
        const val MARKER_LAYER = "kondis-marker"
        const val IMAGE_HALO = "kondis-marker-halo"
        const val IMAGE_ARROW = "kondis-marker-arrow"
        const val IMAGE_DOT = "kondis-marker-dot"
        const val IMAGE_APPROXIMATE = "kondis-marker-approximate"
        const val IMAGE_NONE = "kondis-marker-none"
        val MARKER_ORANGE = android.graphics.Color.rgb(246, 130, 31)
        val MARKER_GREY = android.graphics.Color.rgb(140, 136, 130)
        val MARKER_EDGE = android.graphics.Color.rgb(41, 39, 37)
        val ACCURACY_FILL = android.graphics.Color.argb(38, 140, 136, 130)
        val ACCURACY_EDGE = android.graphics.Color.argb(90, 140, 136, 130)

        /** The route keeps its rust colour on the light map; on the dark one the brighter accent reads better. */
        fun routeColor(palette: MapPalette) = if (palette == DarkMapPalette) MARKER_ORANGE else ROUTE_COLOR

        /** White disc with a soft shadow all round, so it reads the same at any bearing. */
        fun markerHalo(
            density: Float,
            dark: Boolean,
        ): Bitmap {
            val radius = 15f * density
            val shadow = 4f * density
            val size = ((radius + shadow) * 2).toInt()
            return createBitmap(size, size).also { bitmap ->
                val paint =
                    Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        color = if (dark) android.graphics.Color.rgb(245, 242, 237) else android.graphics.Color.WHITE
                        setShadowLayer(shadow, 0f, 0f, 0x66000000)
                    }
                Canvas(bitmap).drawCircle(size / 2f, size / 2f, radius, paint)
            }
        }

        /** Orange arrow pointing north; the indicator layer turns it to the bearing. */
        fun markerArrow(density: Float): Bitmap {
            val half = 11f * density
            val size = (half * 2).toInt()
            return createBitmap(size, size).also { bitmap ->
                val c = half
                val s = 10f * density
                val arrow =
                    Path().apply {
                        moveTo(c, c - s)
                        lineTo(c + s * 0.78f, c + s * 0.82f)
                        lineTo(c, c + s * 0.42f)
                        lineTo(c - s * 0.78f, c + s * 0.82f)
                        close()
                    }
                val canvas = Canvas(bitmap)
                canvas.drawPath(arrow, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = MARKER_ORANGE })
                canvas.drawPath(arrow, edgePaint(density))
            }
        }

        fun markerDot(
            density: Float,
            fill: Int,
        ): Bitmap {
            val radius = 8f * density
            val size = ((radius + density) * 2).toInt()
            return createBitmap(size, size).also { bitmap ->
                val canvas = Canvas(bitmap)
                canvas.drawCircle(size / 2f, size / 2f, radius, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = fill })
                canvas.drawCircle(size / 2f, size / 2f, radius, edgePaint(density))
            }
        }

        fun edgePaint(density: Float) =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = MARKER_EDGE
                style = Paint.Style.STROKE
                strokeWidth = 1.5f * density
                strokeJoin = Paint.Join.ROUND
            }
    }
}
