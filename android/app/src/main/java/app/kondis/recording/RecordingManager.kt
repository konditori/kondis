package app.kondis.recording

import android.location.Location
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import java.time.Duration
import java.time.Instant
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class RecordingManager
    @Inject
    constructor(
        private val store: RecordingPersistence,
    ) {
        private val restored = store.load()
        private val mutableState = MutableStateFlow(restored?.state?.recovered() ?: RecordingState())
        val state: StateFlow<RecordingState> = mutableState.asStateFlow()

        // Time goes on from the checkpoint: nothing was recorded while the app was not running, maybe for hours.
        private var activeSince: Instant? = restored?.activeSince?.let { Instant.now() }
        private var elapsedBeforeActive = restored?.state?.elapsedSeconds ?: 0L
        private var lastPersistedAt: Instant = Instant.EPOCH

        /** Where the counted distance ends. Steps too short to count add up from here until they do. */
        private var lastCounted: TrackPoint? = restored?.state?.points?.lastOrNull()

        fun start(sport: String = "run"): Boolean {
            if (mutableState.value.mode != RecordingMode.Idle && mutableState.value.mode != RecordingMode.Saved) {
                return false
            }
            val now = Instant.now()
            activeSince = now
            elapsedBeforeActive = 0
            lastCounted = null
            mutableState.value =
                RecordingState(
                    mode = RecordingMode.Recording,
                    startedAt = now,
                    sport = sport,
                    liveSessionId = UUID.randomUUID().toString(),
                )
            persist()
            return true
        }

        fun pause() {
            if (mutableState.value.mode != RecordingMode.Recording) return
            updateElapsed()
            elapsedBeforeActive = mutableState.value.elapsedSeconds
            activeSince = null
            mutableState.update { it.copy(mode = RecordingMode.Paused) }
            persist()
        }

        fun resume() {
            if (mutableState.value.mode != RecordingMode.Paused) return
            activeSince = Instant.now()
            mutableState.update { it.copy(mode = RecordingMode.Recording, errorMessage = null) }
            persist()
        }

        fun tick() {
            if (mutableState.value.mode != RecordingMode.Recording) return
            updateElapsed()
            // Also without new points, so that a restart does not lose the time spent standing still.
            persistNowAndThen()
        }

        fun addLocation(location: Location) {
            if (mutableState.value.mode != RecordingMode.Recording || location.accuracy > 50f) return
            addPoint(location.toTrackPoint())
        }

        internal fun addPoint(point: TrackPoint) {
            if (mutableState.value.mode != RecordingMode.Recording || point.accuracyMeters > 50f) return
            val segment = lastCounted?.let { distanceMeters(it, point) }
            // Stationary jitter waits, and a GPS teleport adds nothing but goes on from where it landed.
            if (segment == null || segment >= MIN_SEGMENT_METERS) lastCounted = point
            val counted = segment?.takeIf { it in MIN_SEGMENT_METERS..MAX_SEGMENT_METERS } ?: 0.0
            mutableState.update { current ->
                current.copy(
                    distanceMeters = current.distanceMeters + counted,
                    points = current.points + point,
                )
            }
            persistNowAndThen()
        }

        fun beginSaving(): RecordingState? {
            val current = mutableState.value
            if (current.mode != RecordingMode.Recording && current.mode != RecordingMode.Paused) return null
            updateElapsed()
            val snapshot = mutableState.value.copy(mode = RecordingMode.Saving, errorMessage = null)
            mutableState.value = snapshot
            activeSince = null
            persist()
            return snapshot
        }

        fun saved() {
            mutableState.update { it.copy(mode = RecordingMode.Saved) }
            store.clear()
        }

        /**
         * Shows [message] without ending a recording that has points: one being saved stays in its review, to save
         * again, and a running one pauses. Only a recording with nothing in it becomes an error to dismiss.
         */
        fun fail(message: String) {
            val current = mutableState.value
            val mode =
                when {
                    current.mode == RecordingMode.Saved -> return
                    current.mode == RecordingMode.Saving -> RecordingMode.Saving
                    current.mode.isActive && current.hasLocation -> RecordingMode.Paused
                    else -> RecordingMode.Error
                }
            pause()
            mutableState.update { it.copy(mode = mode, errorMessage = message) }
            persist()
        }

        fun reset() {
            activeSince = null
            elapsedBeforeActive = 0
            mutableState.value = RecordingState()
            store.clear()
        }

        private fun updateElapsed() {
            val since = activeSince ?: return
            val activeElapsed = Duration.between(since, Instant.now()).seconds.coerceAtLeast(0)
            mutableState.update { it.copy(elapsedSeconds = elapsedBeforeActive + activeElapsed) }
        }

        /**
         * A new fix arrives every second. Writing the whole track each time is wasted
         * work, so points are checkpointed every few seconds and on every mode change.
         */
        private fun persistNowAndThen() {
            if (Duration.between(lastPersistedAt, Instant.now()) >= CHECKPOINT_INTERVAL) persist()
        }

        private fun persist() {
            lastPersistedAt = Instant.now()
            store.save(mutableState.value, activeSince, elapsedBeforeActive)
        }

        /** Earlier versions of the app ended a recording that could not be saved with an error; it can be saved again. */
        private fun RecordingState.recovered(): RecordingState =
            if (mode == RecordingMode.Error && hasLocation) copy(mode = RecordingMode.Saving) else this

        private companion object {
            val CHECKPOINT_INTERVAL: Duration = Duration.ofSeconds(10)
            const val MIN_SEGMENT_METERS = 1.5
            const val MAX_SEGMENT_METERS = 250.0
        }
    }
