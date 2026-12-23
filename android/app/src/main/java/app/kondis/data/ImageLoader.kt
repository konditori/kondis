package app.kondis.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.SystemClock
import android.util.LruCache
import androidx.compose.ui.unit.IntSize
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.AppSettings
import app.kondis.data.settings.SettingsRepository
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Cache
import okio.ByteString.Companion.encodeUtf8
import java.io.File
import java.net.URI
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Loads photos and profile pictures. The files stay on disk for as long as the server allows and the bitmaps in
 * memory, so an image that scrolls back into view is not downloaded again. The images are private: each account has
 * its own directory, and it is emptied when the account signs out.
 */
@Singleton
class ImageLoader
    @Inject
    constructor(
        @ApplicationContext context: Context,
        private val apiFactory: KondisApiFactory,
        private val settingsRepository: SettingsRepository,
    ) {
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        private val directory = File(context.cacheDir, "images")

        /** The disk caches opened by this process, by account. They stay open: a request may still be using one. */
        private val files = mutableMapOf<String, Cache>()
        private val loads = mutableMapOf<Pair<ImageKey, IntSize?>, SharedLoad>()
        private val bitmaps =
            object : LruCache<ImageKey, LoadedImage>(bitmapBytes()) {
                override fun sizeOf(
                    key: ImageKey,
                    value: LoadedImage,
                ): Int = value.bitmap.allocationByteCount
            }

        init {
            scope.launch {
                settingsRepository.settings
                    .map { it.accountKey }
                    .distinctUntilChanged()
                    .collect { account ->
                        runCatching { withContext(Dispatchers.IO) { forgetAllBut(account) } }
                            .logFailure(TAG, "Could not remove another account's images")
                    }
            }
        }

        /** The image at [path] on the server, or null if it cannot be loaded. It is at least as large as [size]. */
        suspend fun load(
            path: String,
            size: IntSize? = null,
        ): Bitmap? {
            val settings = settingsRepository.settings.first()
            val account = settings.accountKey ?: return null
            val url =
                runCatching { URI(settings.serverUrl).resolve(path).toString() }
                    .logFailure(TAG, "Could not resolve image $path")
                    .getOrNull() ?: return null
            val key = ImageKey(account, url)
            bitmaps.get(key)?.takeIf { it.fits(size) }?.let { return it.bitmap }
            return runCatching { shared(key to size) { fetch(settings, key, size) } }
                .logFailure(TAG, "Could not load image $url")
                .getOrNull()
        }

        private suspend fun fetch(
            settings: AppSettings,
            key: ImageKey,
            size: IntSize?,
        ): Bitmap? {
            val bytes =
                withContext(Dispatchers.IO) {
                    apiFactory
                        .createForImages(settings, filesOf(key.account))
                        .activityImage(key.url)
                        .use { it.bytes() }
                }
            return decodeImage(bytes, size)?.also { bitmaps.put(key, it) }?.bitmap
        }

        /** Runs [load] once for everyone who waits for [key], and stops it when nobody does any more. */
        private suspend fun shared(
            key: Pair<ImageKey, IntSize?>,
            load: suspend () -> Bitmap?,
        ): Bitmap? {
            val current =
                synchronized(loads) {
                    loads.getOrPut(key) { SharedLoad(scope.async { load() }) }.also { it.waiting++ }
                }
            try {
                return current.bitmap.await()
            } finally {
                synchronized(loads) {
                    if (--current.waiting == 0) {
                        loads.remove(key)
                        current.bitmap.cancel()
                    }
                }
            }
        }

        private fun filesOf(account: String): Cache =
            synchronized(files) {
                files.getOrPut(account) { Cache(File(directory, directoryName(account)), DISK_CACHE_BYTES) }
            }

        private fun forgetAllBut(account: String?) {
            bitmaps
                .snapshot()
                .keys
                .filter { it.account != account }
                .forEach(bitmaps::remove)
            synchronized(files) {
                files.filterKeys { it != account }.values.forEach(Cache::evictAll)
                val open = (files.keys + listOfNotNull(account)).map(::directoryName)
                directory
                    .listFiles()
                    .orEmpty()
                    .filter { it.name !in open }
                    .forEach(File::deleteRecursively)
            }
        }

        private companion object {
            const val DISK_CACHE_BYTES = 100L * 1024 * 1024
            const val MIN_BITMAP_BYTES = 8L * 1024 * 1024
            const val MAX_BITMAP_BYTES = 64L * 1024 * 1024

            fun bitmapBytes(): Int {
                val heap = Runtime.getRuntime().maxMemory()
                return (heap / 8).coerceIn(MIN_BITMAP_BYTES, MAX_BITMAP_BYTES).toInt()
            }

            fun directoryName(account: String) = account.encodeUtf8().sha256().hex()
        }
    }

private data class ImageKey(
    val account: String,
    val url: String,
)

private class SharedLoad(
    val bitmap: Deferred<Bitmap?>,
) {
    var waiting = 0
}

/** A [bitmap] of an image that is [width] by [height] pixels, decoded at one [sample]th of that. */
internal class LoadedImage(
    val bitmap: Bitmap,
    private val width: Int,
    private val height: Int,
    private val sample: Int,
) {
    private val loadedAt = SystemClock.elapsedRealtime()

    /** Large enough for [size], and recent enough: a profile picture keeps its address when it changes. */
    fun fits(size: IntSize?) =
        sample <= sampleFor(width, height, size) && SystemClock.elapsedRealtime() - loadedAt < BITMAP_LIFETIME_MS
}

internal fun decodeImage(
    bytes: ByteArray,
    size: IntSize?,
): LoadedImage? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val sample = sampleFor(bounds.outWidth, bounds.outHeight, size)
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
    return LoadedImage(bitmap, bounds.outWidth, bounds.outHeight, sample)
}

/** The largest power of two an image can be divided by and still cover [size] in both directions. */
internal fun sampleFor(
    width: Int,
    height: Int,
    size: IntSize?,
): Int {
    if (size == null) return 1
    var sample = 1
    while (width / (sample * 2) >= size.width.coerceAtLeast(1) &&
        height / (sample * 2) >= size.height.coerceAtLeast(1)
    ) {
        sample *= 2
    }
    return sample
}

/** As long as the server lets a profile picture be reused. */
private const val BITMAP_LIFETIME_MS = 60 * 60 * 1_000L

private const val TAG = "KondisImages"
