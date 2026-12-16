package app.kondis.ui.record

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Point
import android.view.MotionEvent
import android.view.ViewConfiguration
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.withRotation
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.kondis.recording.TrackPoint
import app.kondis.recording.distanceMeters
import app.kondis.ui.components.ROUTE_COLOR
import org.osmdroid.config.Configuration
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.CustomZoomButtonsController
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Overlay
import org.osmdroid.views.overlay.Polyline
import java.io.File
import kotlin.math.abs
import kotlin.math.hypot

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

private const val FOLLOW_ZOOM = 17.0
private const val CAMERA_GLIDE_MILLIS = 950

/** Ignore heading changes smaller than this so the map doesn't wobble on GPS noise. */
private const val HEADING_DEADBAND_DEGREES = 4f

/**
 * Live recording map. The route grows point by point instead of being redrawn,
 * and the camera glides between one-second fixes so movement looks continuous.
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
    val context = LocalContext.current
    val density = LocalDensity.current
    val obscuredBottomPx = with(density) { obscuredBottom.roundToPx() }
    val holder = remember { LiveMapHolder(context, density.density, onUserPan = { state.following = false }) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle

    DisposableEffect(lifecycle) {
        val observer =
            LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_RESUME -> holder.map.onResume()
                    Lifecycle.Event.ON_PAUSE -> holder.map.onPause()
                    else -> Unit
                }
            }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            holder.map.onDetach()
        }
    }

    AndroidView(
        factory = { holder.map },
        modifier = modifier,
        update = {
            holder.syncRoute(points)
            holder.marker.location = location ?: approximateLocation
            holder.marker.approximate = location == null
            holder.marker.heading = heading
            holder.setObscuredBottom(obscuredBottomPx, state.headingUp)
            it.invalidate()
        },
    )

    // Keep the last accepted heading so small wobbles and stops don't rotate the map.
    var stableHeading by remember { mutableStateOf<Float?>(null) }
    LaunchedEffect(heading) {
        val current = stableHeading
        if (heading != null && (current == null || abs(shortestTurn(current, heading)) >= HEADING_DEADBAND_DEGREES)) {
            stableHeading = heading
        }
    }

    // After a pan by hand, "follow me" must bring the camera back even if the athlete hasn't moved.
    LaunchedEffect(state.following) {
        if (!state.following) holder.cameraTarget = null
    }

    // Until GPS has a fix, the network's rough position keeps the map off the world view.
    val cameraTarget = location ?: approximateLocation
    val progress = remember { Animatable(1f) }
    LaunchedEffect(cameraTarget?.latitude, cameraTarget?.longitude, stableHeading, state.headingUp, state.following) {
        val target = cameraTarget ?: return@LaunchedEffect
        val map = holder.map
        val targetOrientation =
            when {
                !state.headingUp -> 0f
                else -> stableHeading?.let { -it } ?: map.mapOrientation
            }
        if (!holder.positioned) {
            map.controller.setZoom(FOLLOW_ZOOM)
            map.setMapOrientation(targetOrientation, false)
            map.controller.setCenter(GeoPoint(target.latitude, target.longitude))
            holder.positioned = true
            holder.cameraTarget = target
            state.orientation = targetOrientation
            return@LaunchedEffect
        }
        // Standing still, each fix lands somewhere inside its accuracy circle. Following
        // those makes the map wobble, so the camera waits until the fix leaves the circle.
        val anchor = holder.cameraTarget
        val jitter = !moving && anchor != null && distanceMeters(anchor, target) <= target.accuracyMeters
        if (state.following && !jitter) holder.cameraTarget = target
        val startCenter = map.mapCenter
        val startLatitude = startCenter.latitude
        val startLongitude = startCenter.longitude
        val startOrientation = map.mapOrientation
        val turn = shortestTurn(startOrientation, targetOrientation)
        val move = state.following && !jitter
        progress.snapTo(0f)
        progress.animateTo(1f, tween(CAMERA_GLIDE_MILLIS, easing = LinearEasing)) {
            if (move) {
                map.controller.setCenter(
                    GeoPoint(
                        startLatitude + (target.latitude - startLatitude) * value,
                        startLongitude + (target.longitude - startLongitude) * value,
                    ),
                )
            }
            val orientation = startOrientation + turn * value
            map.setMapOrientation(orientation)
            state.orientation = orientation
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

private class LiveMapHolder(
    context: Context,
    private val density: Float,
    onUserPan: () -> Unit,
) {
    var positioned = false

    /** Where the camera last went, to tell a real move from GPS jitter. */
    var cameraTarget: TrackPoint? = null
    private var routePointCount = 0
    private val casing =
        Polyline().apply {
            outlinePaint.color = android.graphics.Color.WHITE
            outlinePaint.strokeWidth = 9f * density
            outlinePaint.strokeCap = Paint.Cap.ROUND
            outlinePaint.strokeJoin = Paint.Join.ROUND
            isGeodesic = false
            infoWindow = null
        }
    private val route =
        Polyline().apply {
            outlinePaint.color = ROUTE_COLOR
            outlinePaint.strokeWidth = 5f * density
            outlinePaint.strokeCap = Paint.Cap.ROUND
            outlinePaint.strokeJoin = Paint.Join.ROUND
            infoWindow = null
        }
    val marker = LocationMarkerOverlay(density)

    val map: MapView =
        run {
            Configuration.getInstance().apply {
                userAgentValue = context.packageName
                osmdroidBasePath = File(context.filesDir, "osmdroid")
                osmdroidTileCache = File(context.cacheDir, "osmdroid-tiles")
            }
            MapView(context).apply {
                setTileSource(TileSourceFactory.MAPNIK)
                setTilesScaledToDpi(true)
                setMultiTouchControls(true)
                zoomController.setVisibility(CustomZoomButtonsController.Visibility.NEVER)
                isVerticalMapRepetitionEnabled = false
                minZoomLevel = 4.0
                maxZoomLevel = 19.0
                overlays += casing
                overlays += route
                overlays += marker
                setOnTouchListener(PanDetector(ViewConfiguration.get(context).scaledTouchSlop, onUserPan))
            }
        }

    /** Appends the points that arrived since the last frame; rebuilds only if the track was reset. */
    fun syncRoute(points: List<TrackPoint>) {
        if (points.size < routePointCount) {
            casing.setPoints(emptyList())
            route.setPoints(emptyList())
            routePointCount = 0
        }
        for (index in routePointCount until points.size) {
            val geoPoint = GeoPoint(points[index].latitude, points[index].longitude)
            casing.addPoint(geoPoint)
            route.addPoint(geoPoint)
        }
        routePointCount = points.size
    }

    /**
     * Moves the map's focal point up out from under the bottom panel. Heading-up
     * puts the athlete lower in the visible area so more of the road ahead shows.
     */
    fun setObscuredBottom(
        obscuredPx: Int,
        headingUp: Boolean,
    ) {
        val height = map.height
        if (height == 0) return
        val visible = (height - obscuredPx).coerceAtLeast(height / 3)
        val focusY = if (headingUp) visible * 0.68f else visible * 0.5f
        val offset = (focusY - height / 2f).toInt()
        if (offset != map.mapCenterOffsetY) map.setMapCenterOffset(0, offset)
    }
}

private class PanDetector(
    private val touchSlop: Int,
    private val onUserPan: () -> Unit,
) : android.view.View.OnTouchListener {
    private var downX = 0f
    private var downY = 0f
    private var panned = false

    override fun onTouch(
        view: android.view.View,
        event: MotionEvent,
    ): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.x
                downY = event.y
                panned = false
            }

            MotionEvent.ACTION_MOVE -> {
                // One-finger drags pan; pinches only zoom, so following stays on.
                if (event.pointerCount == 1 && hypot(event.x - downX, event.y - downY) > touchSlop) {
                    panned = true
                    onUserPan()
                }
            }

            MotionEvent.ACTION_UP -> {
                if (!panned) view.performClick()
            }
        }
        // Never consume the event; the map still handles its own gestures.
        return false
    }
}

/**
 * Draws the athlete as a white disc with an orange arrow in the direction of travel,
 * or a grey dot while the position is only the network's estimate.
 */
internal class LocationMarkerOverlay(
    private val density: Float,
) : Overlay() {
    var location: TrackPoint? = null
    var heading: Float? = null
    var approximate = false
    private val pixel = Point()
    private val halo =
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.WHITE
            setShadowLayer(3f * density, 0f, 1f * density, 0x55000000)
        }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = android.graphics.Color.rgb(246, 130, 31) }
    private val approximateFill =
        Paint(
            Paint.ANTI_ALIAS_FLAG,
        ).apply { color = android.graphics.Color.rgb(140, 136, 130) }
    private val edge =
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.rgb(41, 39, 37)
            style = Paint.Style.STROKE
            strokeWidth = 1.5f * density
            strokeJoin = Paint.Join.ROUND
        }
    private val arrow = Path()

    override fun draw(
        canvas: Canvas,
        mapView: MapView,
        shadow: Boolean,
    ) {
        if (shadow) return
        val point = location ?: return
        mapView.projection.toPixels(GeoPoint(point.latitude, point.longitude), pixel)
        val x = pixel.x.toFloat()
        val y = pixel.y.toFloat()
        canvas.drawCircle(x, y, 15f * density, halo)
        val bearing = heading
        if (approximate) {
            canvas.drawCircle(x, y, 8f * density, approximateFill)
            canvas.drawCircle(x, y, 8f * density, edge)
            return
        }
        if (bearing == null) {
            canvas.drawCircle(x, y, 8f * density, fill)
            canvas.drawCircle(x, y, 8f * density, edge)
            return
        }
        // The canvas is already rotated with the map, so rotating by the bearing
        // relative to north points the arrow along the direction of travel.
        canvas.withRotation(bearing, x, y) {
            val size = 10f * density
            arrow.reset()
            arrow.moveTo(x, y - size)
            arrow.lineTo(x + size * 0.78f, y + size * 0.82f)
            arrow.lineTo(x, y + size * 0.42f)
            arrow.lineTo(x - size * 0.78f, y + size * 0.82f)
            arrow.close()
            drawPath(arrow, fill)
            drawPath(arrow, edge)
        }
    }
}
