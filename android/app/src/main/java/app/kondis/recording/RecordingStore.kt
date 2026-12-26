package app.kondis.recording

import android.content.Context
import android.util.AtomicFile
import androidx.annotation.VisibleForTesting
import app.kondis.data.logFailure
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileNotFoundException
import java.io.RandomAccessFile
import java.time.Instant
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import javax.inject.Inject
import javax.inject.Singleton

/** Only app versions that kept the whole recording in one file wrote these. */
@Serializable
private data class StoredPoint(
    val latitude: Double,
    val longitude: Double,
    val altitude: Double?,
    val recordedAt: String,
    val accuracyMeters: Float,
)

@Serializable
private data class StoredRecording(
    val mode: String,
    val startedAt: String?,
    val elapsedSeconds: Long,
    val distanceMeters: Double,
    /** How much of the points file belongs to this checkpoint. */
    val pointsBytes: Long = 0,
    val points: List<StoredPoint>? = null,
    val errorMessage: String?,
    val activeSince: String?,
    val elapsedBeforeActive: Long,
    /** Null in checkpoints of app versions that forgot the sport. */
    val sport: String? = null,
    val liveSessionId: String? = null,
)

data class RestoredRecording(
    val state: RecordingState,
    val activeSince: Instant?,
    val elapsedBeforeActive: Long,
)

interface RecordingPersistence {
    fun load(): RestoredRecording?

    fun save(
        state: RecordingState,
        activeSince: Instant?,
        elapsedBeforeActive: Long,
    )

    fun clear()
}

/**
 * Checkpoints the recording in progress, so it survives the death of the process. Points go to the end of a file of
 * their own, and a small file says how much of it counts: a crash between the two leaves the previous checkpoint.
 */
@Singleton
class RecordingStore
    @Inject
    constructor(
        @ApplicationContext context: Context,
        private val json: Json,
    ) : RecordingPersistence {
        private val directory = File(context.filesDir, "recording")
        private val file = AtomicFile(File(directory, "state.json"))
        private val legacyFile = AtomicFile(File(directory, "active.json"))

        /** Which points are stored already. Set by [load], and from then on only by the writer thread. */
        private var stored = StoredPoints()

        override fun load(): RestoredRecording? =
            runCatching {
                val content = file.readOrNull() ?: legacyFile.readOrNull() ?: return null
                val recording = json.decodeFromString<StoredRecording>(content.decodeToString())
                val mode = RecordingMode.entries.firstOrNull { it.name == recording.mode } ?: return null
                if (mode == RecordingMode.Idle || mode == RecordingMode.Saved) return null
                val startedAt = recording.startedAt?.let(Instant::parse)
                RestoredRecording(
                    state =
                        RecordingState(
                            mode = mode,
                            startedAt = startedAt,
                            elapsedSeconds = recording.elapsedSeconds,
                            distanceMeters = recording.distanceMeters,
                            points =
                                recording.points?.map {
                                    TrackPoint(
                                        latitude = it.latitude,
                                        longitude = it.longitude,
                                        altitude = it.altitude,
                                        recordedAt = Instant.parse(it.recordedAt),
                                        accuracyMeters = it.accuracyMeters,
                                    )
                                } ?: readPoints(pointsFileName(startedAt), recording.pointsBytes),
                            errorMessage = recording.errorMessage,
                            sport = recording.sport ?: "run",
                            liveSessionId = recording.liveSessionId,
                        ),
                    activeSince = recording.activeSince?.let(Instant::parse),
                    elapsedBeforeActive = recording.elapsedBeforeActive,
                )
            }.logFailure(TAG, "Could not restore the recording checkpoint")
                .getOrNull()

        private fun readPoints(
            fileName: String,
            bytes: Long,
        ): List<TrackPoint> {
            if (bytes == 0L) return emptyList()
            val content = File(directory, fileName).readBytes()
            val text = String(content, 0, minOf(bytes, content.size.toLong()).toInt(), Charsets.US_ASCII)
            // Everything the checkpoint counts was on disk before it, so this cuts nothing off a sound file.
            val complete = text.substring(0, text.lastIndexOf('\n') + 1)
            val points =
                complete
                    .lineSequence()
                    .filter(String::isNotEmpty)
                    .mapNotNull(::decodePoint)
                    .toList()
            stored = StoredPoints(fileName, points.size, complete.length.toLong())
            return points
        }

        // Encoding and fsyncing takes milliseconds, too slow for the main thread that delivers
        // GPS fixes. Writes run in order on one background thread, and a write that a newer
        // save or clear has replaced is skipped; the next one stores its points too.
        private val writer =
            Executors.newSingleThreadExecutor { runnable ->
                Thread(runnable, "recording-store").apply { isDaemon = true }
            }
        private val generation = AtomicLong()

        override fun save(
            state: RecordingState,
            activeSince: Instant?,
            elapsedBeforeActive: Long,
        ) {
            val ticket = generation.incrementAndGet()
            writer.execute {
                if (generation.get() == ticket) {
                    // After a failure the previous checkpoint stays intact; the next save tries again.
                    runCatching { write(state, activeSince, elapsedBeforeActive) }
                        .onFailure { logFailure(TAG, "Could not save the recording checkpoint", it) }
                }
            }
        }

        private fun write(
            state: RecordingState,
            activeSince: Instant?,
            elapsedBeforeActive: Long,
        ) {
            directory.mkdirs()
            val points = appendPoints(state)
            val recording =
                StoredRecording(
                    mode = state.mode.name,
                    startedAt = state.startedAt?.toString(),
                    elapsedSeconds = state.elapsedSeconds,
                    distanceMeters = state.distanceMeters,
                    pointsBytes = points.bytes,
                    errorMessage = state.errorMessage,
                    activeSince = activeSince?.toString(),
                    elapsedBeforeActive = elapsedBeforeActive,
                    sport = state.sport,
                    liveSessionId = state.liveSessionId,
                )
            val output = file.startWrite()
            try {
                output.write(json.encodeToString(recording).encodeToByteArray())
                file.finishWrite(output)
            } catch (error: Exception) {
                file.failWrite(output)
                throw error
            }
            stored = points
            // Only a checkpoint that is in place replaces the one of an older app version.
            if (legacyFile.baseFile.exists() && file.baseFile.exists()) legacyFile.delete()
        }

        /** Stores the points added since the last checkpoint. A recording only ever adds points at the end. */
        private fun appendPoints(state: RecordingState): StoredPoints {
            val name = pointsFileName(state.startedAt)
            val pointsFile = File(directory, name)
            val from =
                stored.takeIf { it.fileName == name && pointsFile.length() >= it.bytes } ?: StoredPoints(name)
            if (from.count >= state.points.size) return from
            val added =
                state.points
                    .subList(from.count, state.points.size)
                    .joinToString(separator = "", transform = ::encodePoint)
                    .encodeToByteArray()
            RandomAccessFile(pointsFile, "rw").use { output ->
                // Drops what a failed checkpoint may have left behind.
                output.setLength(from.bytes)
                output.seek(from.bytes)
                output.write(added)
                output.fd.sync()
            }
            return StoredPoints(name, state.points.size, from.bytes + added.size)
        }

        override fun clear() {
            generation.incrementAndGet()
            writer.execute {
                legacyFile.delete()
                file.delete()
                directory.listFiles { _, name -> name.startsWith(POINTS_PREFIX) }?.forEach { it.delete() }
                stored = StoredPoints()
            }
        }

        /** Waits for the writes asked for so far. */
        @VisibleForTesting
        internal fun awaitWrites() {
            writer.submit {}.get()
        }

        private data class StoredPoints(
            val fileName: String? = null,
            val count: Int = 0,
            val bytes: Long = 0,
        )
    }

/** Null when there is no checkpoint, the usual case: nothing was recording. */
private fun AtomicFile.readOrNull(): ByteArray? =
    try {
        readFully()
    } catch (_: FileNotFoundException) {
        null
    }

/** Each recording has its own points file, so a new one never writes over points that still count. */
private fun pointsFileName(startedAt: Instant?) = "$POINTS_PREFIX${startedAt?.toEpochMilli() ?: 0}.csv"

/** One line: latitude, longitude, altitude or nothing, time in milliseconds, accuracy. */
private fun encodePoint(point: TrackPoint) =
    "${point.latitude},${point.longitude},${point.altitude ?: ""}," +
        "${point.recordedAt.toEpochMilli()},${point.accuracyMeters}\n"

private fun decodePoint(line: String): TrackPoint? {
    val fields = line.split(',')
    return runCatching {
        TrackPoint(
            latitude = fields[0].toDouble(),
            longitude = fields[1].toDouble(),
            altitude = fields[2].ifEmpty { null }?.toDouble(),
            recordedAt = Instant.ofEpochMilli(fields[3].toLong()),
            accuracyMeters = fields[4].toFloat(),
        )
    }.logFailure(TAG, "Skipped a damaged point of the recording").getOrNull()
}

private const val POINTS_PREFIX = "points-"
private const val TAG = "KondisRecording"
