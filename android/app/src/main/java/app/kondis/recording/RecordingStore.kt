package app.kondis.recording

import android.content.Context
import android.util.AtomicFile
import app.kondis.data.logFailure
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileNotFoundException
import java.time.Instant
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import javax.inject.Inject
import javax.inject.Singleton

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
    val points: List<StoredPoint>,
    val errorMessage: String?,
    val activeSince: String?,
    val elapsedBeforeActive: Long,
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

@Singleton
class RecordingStore
    @Inject
    constructor(
        @ApplicationContext context: Context,
        private val json: Json,
    ) : RecordingPersistence {
        private val file = AtomicFile(File(context.filesDir, "recording/active.json"))

        override fun load(): RestoredRecording? =
            runCatching {
                val stored = json.decodeFromString<StoredRecording>(file.readFully().decodeToString())
                val mode = RecordingMode.entries.firstOrNull { it.name == stored.mode } ?: return null
                if (mode == RecordingMode.Idle || mode == RecordingMode.Saved) return null
                RestoredRecording(
                    state =
                        RecordingState(
                            mode = mode,
                            startedAt = stored.startedAt?.let(Instant::parse),
                            elapsedSeconds = stored.elapsedSeconds,
                            distanceMeters = stored.distanceMeters,
                            points =
                                stored.points.map {
                                    TrackPoint(
                                        latitude = it.latitude,
                                        longitude = it.longitude,
                                        altitude = it.altitude,
                                        recordedAt = Instant.parse(it.recordedAt),
                                        accuracyMeters = it.accuracyMeters,
                                    )
                                },
                            errorMessage = stored.errorMessage,
                        ),
                    activeSince = stored.activeSince?.let(Instant::parse),
                    elapsedBeforeActive = stored.elapsedBeforeActive,
                )
            }.onFailure { error ->
                // No checkpoint is the usual case: nothing was recording.
                if (error !is FileNotFoundException) {
                    logFailure(
                        TAG,
                        "Could not restore the recording checkpoint",
                        error,
                    )
                }
            }.getOrNull()

        // Encoding and fsyncing a long track takes tens of milliseconds, too slow for the
        // main thread that delivers GPS fixes. Writes run in order on one background
        // thread, and a write that a newer save or clear has replaced is skipped.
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
                if (generation.get() == ticket) write(state, activeSince, elapsedBeforeActive)
            }
        }

        private fun write(
            state: RecordingState,
            activeSince: Instant?,
            elapsedBeforeActive: Long,
        ) {
            file.baseFile.parentFile?.mkdirs()
            val stored =
                StoredRecording(
                    mode = state.mode.name,
                    startedAt = state.startedAt?.toString(),
                    elapsedSeconds = state.elapsedSeconds,
                    distanceMeters = state.distanceMeters,
                    points =
                        state.points.map {
                            StoredPoint(
                                latitude = it.latitude,
                                longitude = it.longitude,
                                altitude = it.altitude,
                                recordedAt = it.recordedAt.toString(),
                                accuracyMeters = it.accuracyMeters,
                            )
                        },
                    errorMessage = state.errorMessage,
                    activeSince = activeSince?.toString(),
                    elapsedBeforeActive = elapsedBeforeActive,
                )
            val output = file.startWrite()
            try {
                output.write(json.encodeToString(stored).encodeToByteArray())
                file.finishWrite(output)
            } catch (error: Exception) {
                // The previous checkpoint stays intact; the next save tries again.
                logFailure(TAG, "Could not save the recording checkpoint", error)
                file.failWrite(output)
            }
        }

        override fun clear() {
            generation.incrementAndGet()
            writer.execute { file.delete() }
        }
    }

private const val TAG = "KondisRecording"
