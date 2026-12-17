package app.kondis.ui.components

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.createBitmap
import app.kondis.data.logFailure
import app.kondis.model.Track
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import okhttp3.Cache
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.tan

@Composable
fun StaticRoutePreview(
    track: Track,
    modifier: Modifier = Modifier,
    currentLocation: List<Double>? = null,
    /** The closest zoom the map may use. A lone point has no extent, so it would otherwise show at street level. */
    maxZoom: Int = 18,
    contentDescription: String? = null,
) {
    val context = LocalContext.current.applicationContext
    val density = LocalDensity.current.density
    var size by remember { mutableStateOf(IntSize.Zero) }
    // Keep showing the previous render until the next one is ready, so the map never blinks empty.
    var bitmap by remember { mutableStateOf<Bitmap?>(null) }

    LaunchedEffect(track, currentLocation, size, density, maxZoom) {
        if (size.width <= 0 || size.height <= 0) return@LaunchedEffect
        bitmap = StaticOsmRenderer.render(context, track, size, density, currentLocation, maxZoom)
    }

    Box(
        modifier =
            modifier
                .background(Kondis.colors.surfaceMuted)
                .onSizeChanged { size = it },
    ) {
        bitmap?.let {
            Image(
                bitmap = it.asImageBitmap(),
                contentDescription = contentDescription ?: tr("activity_route_map"),
                modifier = Modifier.fillMaxSize(),
                contentScale = ContentScale.FillBounds,
            )
        }
        Text(
            text = "© OpenStreetMap",
            modifier = Modifier.align(Alignment.BottomEnd).padding(3.dp),
            color =
                androidx.compose.ui.graphics
                    .Color(0xFF6B655E),
            fontSize = 9.sp,
        )
    }
}

/** The web's --chart-route. Map tiles stay light in dark mode, so the light value is used on maps. */
internal val ROUTE_COLOR = Color.rgb(169, 67, 14)

private object StaticOsmRenderer {
    private const val TILE_SIZE = 256
    private const val MAX_LATITUDE = 85.05112878
    private val RENDER_SLOTS = Semaphore(2)
    private val TILE_MEMORY_CACHE =
        object : LruCache<String, Bitmap>(32 * 1024) {
            override fun sizeOf(
                key: String,
                value: Bitmap,
            ): Int = value.byteCount / 1024
        }

    @Volatile private var httpClient: OkHttpClient? = null

    suspend fun render(
        context: Context,
        track: Track,
        size: IntSize,
        density: Float,
        currentLocation: List<Double>?,
        maxZoom: Int,
    ): Bitmap =
        RENDER_SLOTS.withPermit {
            withContext(Dispatchers.IO) {
                val coordinates =
                    track.coordinates
                        .asSequence()
                        .filter { it.size >= 2 && it[0].isFinite() && it[1].isFinite() }
                        .map { Coordinate(it[0].coerceIn(-180.0, 180.0), it[1].coerceIn(-MAX_LATITUDE, MAX_LATITUDE)) }
                        .toList()
                        .downsampleCoordinates(600)
                val current = currentLocation?.toCoordinateOrNull()
                val viewportCoordinates = coordinates + listOfNotNull(current)
                if (viewportCoordinates.isEmpty()) return@withContext emptyMap(size)

                val viewport = viewportFor(viewportCoordinates, size, (24f * density).toDouble(), maxZoom)
                val output = emptyMap(size)
                val canvas = Canvas(output)
                val firstTileX = floor(viewport.left / TILE_SIZE).toInt()
                val lastTileX = floor((viewport.left + size.width - 1) / TILE_SIZE).toInt()
                val firstTileY = floor(viewport.top / TILE_SIZE).toInt()
                val lastTileY = floor((viewport.top + size.height - 1) / TILE_SIZE).toInt()
                val tileCount = 1 shl viewport.zoom

                for (tileY in firstTileY..lastTileY) {
                    if (tileY !in 0 until tileCount) continue
                    for (tileX in firstTileX..lastTileX) {
                        currentCoroutineContext().ensureActive()
                        val wrappedX = ((tileX % tileCount) + tileCount) % tileCount
                        loadTile(context, viewport.zoom, wrappedX, tileY)?.let { tile ->
                            canvas.drawBitmap(
                                tile,
                                (tileX * TILE_SIZE - viewport.left).toFloat(),
                                (tileY * TILE_SIZE - viewport.top).toFloat(),
                                null,
                            )
                        }
                    }
                }

                if (coordinates.size > 1) drawRoute(canvas, coordinates, viewport, density)
                current?.let { drawCurrentLocation(canvas, it, viewport, density) }
                output
            }
        }

    private fun emptyMap(size: IntSize): Bitmap =
        createBitmap(
            size.width.coerceAtLeast(1),
            size.height.coerceAtLeast(1),
        ).apply { eraseColor(Color.rgb(240, 238, 233)) }

    private fun viewportFor(
        coordinates: List<Coordinate>,
        size: IntSize,
        padding: Double,
        maxZoom: Int,
    ): Viewport {
        var selectedZoom = 1
        for (zoom in maxZoom.coerceIn(1, 18) downTo 1) {
            val projected = coordinates.map { project(it, zoom) }
            val width = projected.maxOf { it.x } - projected.minOf { it.x }
            val height = projected.maxOf { it.y } - projected.minOf { it.y }
            if (width <= size.width - padding * 2 && height <= size.height - padding * 2) {
                selectedZoom = zoom
                break
            }
        }
        val projected = coordinates.map { project(it, selectedZoom) }
        val centerX = (projected.minOf { it.x } + projected.maxOf { it.x }) / 2
        val centerY = (projected.minOf { it.y } + projected.maxOf { it.y }) / 2
        return Viewport(selectedZoom, centerX - size.width / 2.0, centerY - size.height / 2.0)
    }

    private fun drawRoute(
        canvas: Canvas,
        coordinates: List<Coordinate>,
        viewport: Viewport,
        density: Float,
    ) {
        val path = Path()
        coordinates.forEachIndexed { index, coordinate ->
            val point = project(coordinate, viewport.zoom)
            val x = (point.x - viewport.left).toFloat()
            val y = (point.y - viewport.top).toFloat()
            if (index == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        val outline =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.WHITE
                style = Paint.Style.STROKE
                strokeWidth = 7f * density
                strokeCap = Paint.Cap.ROUND
                strokeJoin = Paint.Join.ROUND
            }
        val route =
            Paint(outline).apply {
                color = ROUTE_COLOR
                strokeWidth = 4f * density
            }
        canvas.drawPath(path, outline)
        canvas.drawPath(path, route)
    }

    private fun drawCurrentLocation(
        canvas: Canvas,
        coordinate: Coordinate,
        viewport: Viewport,
        density: Float,
    ) {
        val point = project(coordinate, viewport.zoom)
        val x = (point.x - viewport.left).toFloat()
        val y = (point.y - viewport.top).toFloat()
        canvas.drawCircle(x, y, 10f * density, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE })
        canvas.drawCircle(x, y, 7f * density, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ROUTE_COLOR })
    }

    private fun project(
        coordinate: Coordinate,
        zoom: Int,
    ): PixelPoint {
        val worldSize = TILE_SIZE * 2.0.pow(zoom)
        val latitudeRadians = coordinate.latitude * PI / 180.0
        return PixelPoint(
            x = (coordinate.longitude + 180.0) / 360.0 * worldSize,
            y = (1.0 - ln(tan(latitudeRadians) + 1.0 / cos(latitudeRadians)) / PI) / 2.0 * worldSize,
        )
    }

    private fun loadTile(
        context: Context,
        zoom: Int,
        x: Int,
        y: Int,
    ): Bitmap? {
        val key = "$zoom/$x/$y"
        TILE_MEMORY_CACHE.get(key)?.let { return it }
        val request =
            Request
                .Builder()
                .url("https://tile.openstreetmap.org/$key.png")
                .header("User-Agent", "${context.packageName}/0.1")
                .build()
        return runCatching {
            client(context).newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use null
                BitmapFactory.decodeStream(response.body.byteStream())?.also { TILE_MEMORY_CACHE.put(key, it) }
            }
        }.logFailure(TAG, "Could not load map tile $key").getOrNull()
    }

    private fun client(context: Context): OkHttpClient =
        httpClient ?: synchronized(this) {
            httpClient ?: OkHttpClient
                .Builder()
                .cache(Cache(File(context.cacheDir, "osm-static-tiles"), 32L * 1024 * 1024))
                .build()
                .also { httpClient = it }
        }
}

private fun List<Coordinate>.downsampleCoordinates(maxPoints: Int): List<Coordinate> {
    if (size <= maxPoints) return this
    val step = (size - 1).toDouble() / (maxPoints - 1)
    return List(maxPoints) { index -> this[(index * step).toInt()] }
}

private data class Coordinate(
    val longitude: Double,
    val latitude: Double,
)

private fun List<Double>.toCoordinateOrNull(): Coordinate? =
    takeIf { size >= 2 && this[0].isFinite() && this[1].isFinite() }
        ?.let { Coordinate(it[0].coerceIn(-180.0, 180.0), it[1].coerceIn(-85.05112878, 85.05112878)) }

private data class PixelPoint(
    val x: Double,
    val y: Double,
)

private data class Viewport(
    val zoom: Int,
    val left: Double,
    val top: Double,
)

private const val TAG = "KondisMap"
