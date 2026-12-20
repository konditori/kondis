package app.kondis.takeout

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import app.kondis.data.logFailure
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink
import java.io.IOException
import java.io.InputStream
import javax.inject.Inject
import javax.inject.Singleton

/**
 * A picked file being uploaded in chunks, a takeout or a video, could not be read: its permission is gone, it was
 * moved, or it changed size. An [IOException], as OkHttp expects from a request body, but not one that sending the
 * chunk again would fix.
 */
class ArchiveReadException(
    message: String,
    cause: Throwable? = null,
) : IOException(message, cause)

/** A document the user picked, with the name and size the server is told about. */
data class TakeoutDocument(
    val uri: Uri,
    val name: String,
    val size: Long,
)

/** Reads picked files, takeout archives and videos, through the content resolver, a chunk at a time, never whole. */
@Singleton
class TakeoutDocuments
    @Inject
    constructor(
        @param:ApplicationContext private val context: Context,
    ) {
        private val resolver: ContentResolver get() = context.contentResolver

        /** The picked document's display name and size, or null when the provider does not say. */
        suspend fun describe(uri: Uri): TakeoutDocument? =
            withContext(Dispatchers.IO) {
                runCatching {
                    var name: String? = null
                    var size: Long? = null
                    resolver
                        .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
                        ?.use { cursor ->
                            if (cursor.moveToFirst()) {
                                val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                                val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
                                if (nameColumn >= 0 && !cursor.isNull(nameColumn)) name = cursor.getString(nameColumn)
                                if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) size = cursor.getLong(sizeColumn)
                            }
                        }
                    val knownSize =
                        size?.takeIf { it >= 0 }
                            ?: resolver.openFileDescriptor(uri, "r")?.use { it.statSize }?.takeIf { it >= 0 }
                    if (name == null || knownSize == null) null else TakeoutDocument(uri, name, knownSize)
                }.logFailure(TAG, "Could not read the picked takeout's name and size").getOrNull()
            }

        /** Whether the document can still be opened and has [size] bytes, as after a restart. */
        suspend fun isReadable(
            uri: Uri,
            size: Long,
        ): Boolean =
            withContext(Dispatchers.IO) {
                runCatching {
                    resolver.openFileDescriptor(uri, "r")?.use { it.statSize < 0 || it.statSize == size } ?: false
                }.getOrDefault(false)
            }

        /** Keeps the document readable across restarts, so an interrupted upload can resume. */
        fun keepAccess(uri: Uri) {
            runCatching { resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
                .logFailure(TAG, "Could not keep access to the takeout file")
        }

        fun releaseAccess(uri: Uri) {
            if (resolver.persistedUriPermissions.none { it.uri == uri }) return
            runCatching { resolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
                .logFailure(TAG, "Could not release the takeout file")
        }

        /**
         * The request body for the [length] bytes at [offset]. Each write opens the document again and seeks, so
         * OkHttp can resend it. [onProgress] hears how many of the chunk's bytes have gone out.
         */
        fun chunk(
            uri: Uri,
            offset: Long,
            length: Long,
            onProgress: (Long) -> Unit,
        ): RequestBody = ChunkBody(resolver, uri, offset, length, onProgress)

        private class ChunkBody(
            private val resolver: ContentResolver,
            private val uri: Uri,
            private val offset: Long,
            private val length: Long,
            private val onProgress: (Long) -> Unit,
        ) : RequestBody() {
            override fun contentType(): MediaType = OCTET_STREAM

            override fun contentLength(): Long = length

            override fun writeTo(sink: BufferedSink) {
                openAt(offset).use { input ->
                    val buffer = ByteArray(BUFFER_BYTES)
                    var written = 0L
                    onProgress(0)
                    while (written < length) {
                        val wanted = minOf(buffer.size.toLong(), length - written).toInt()
                        val read =
                            try {
                                input.read(buffer, 0, wanted)
                            } catch (error: IOException) {
                                throw ArchiveReadException("Could not read the picked file", error)
                            }
                        if (read < 0) throw ArchiveReadException("The picked file is shorter than when it was picked")
                        sink.write(buffer, 0, read)
                        written += read
                        onProgress(written)
                    }
                }
            }

            /** A stream positioned at [position]: a seek when the provider gives a file, else a skip. */
            private fun openAt(position: Long): InputStream {
                try {
                    resolver.openFileDescriptor(uri, "r")?.let { descriptor ->
                        val stream = ParcelFileDescriptor.AutoCloseInputStream(descriptor)
                        try {
                            stream.channel.position(position)
                            return stream
                        } catch (_: IOException) {
                            // A pipe cannot seek; skipping through a fresh stream below still works.
                            stream.close()
                        }
                    }
                    val stream = resolver.openInputStream(uri) ?: throw ArchiveReadException("The picked file is gone")
                    try {
                        skipFully(stream, position)
                    } catch (error: IOException) {
                        stream.close()
                        throw error
                    }
                    return stream
                } catch (error: ArchiveReadException) {
                    throw error
                } catch (error: IOException) {
                    throw ArchiveReadException("Could not open the picked file", error)
                } catch (error: SecurityException) {
                    throw ArchiveReadException("No longer allowed to read the picked file", error)
                } catch (error: IllegalArgumentException) {
                    throw ArchiveReadException("Could not open the picked file", error)
                }
            }

            private fun skipFully(
                stream: InputStream,
                count: Long,
            ) {
                var remaining = count
                val scratch = ByteArray(BUFFER_BYTES)
                while (remaining > 0) {
                    val skipped = stream.skip(remaining)
                    if (skipped > 0) {
                        remaining -= skipped
                        continue
                    }
                    // skip() may do nothing without reaching the end; reading tells the two apart.
                    val read = stream.read(scratch, 0, minOf(scratch.size.toLong(), remaining).toInt())
                    if (read < 0) throw ArchiveReadException("The picked file is shorter than when it was picked")
                    remaining -= read
                }
            }
        }

        private companion object {
            const val BUFFER_BYTES = 64 * 1024
            val OCTET_STREAM = "application/octet-stream".toMediaType()
        }
    }

private const val TAG = "KondisTakeout"
