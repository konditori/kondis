package app.kondis.ui.record

import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.ActivityRepository
import app.kondis.data.failureReason
import app.kondis.data.logFailure
import app.kondis.model.defaultWorkoutTitle
import app.kondis.recording.EmptyRecordingException
import app.kondis.recording.GpxWriter
import app.kondis.recording.LiveTrackingRepository
import app.kondis.recording.RecordingManager
import app.kondis.recording.RecordingMode
import app.kondis.recording.RecordingService
import app.kondis.recording.RecordingState
import app.kondis.recording.TrackPoint
import app.kondis.ui.i18n.tr
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Instant
import javax.inject.Inject

data class RecordingUiState(
    val recording: RecordingState = RecordingState(),
    val sport: String = "run",
    val title: String = "",
    val uploading: Boolean = false,
    val savedActivityId: String? = null,
    val gpsFix: TrackPoint? = null,
    /** A rough position from the network or the last known fix, to place the map before GPS has one. */
    val approximateLocation: TrackPoint? = null,
)

@HiltViewModel
class RecordingViewModel
    @Inject
    constructor(
        @param:ApplicationContext private val context: Context,
        private val manager: RecordingManager,
        private val gpxWriter: GpxWriter,
        private val activityRepository: ActivityRepository,
        private val liveTracking: LiveTrackingRepository,
    ) : ViewModel() {
        /** The choice for the next recording. One in progress has its own sport, which outlives the app. */
        private val sport = MutableStateFlow("run")

        /** A finished recording restored after the app was killed opens in its review, which needs a title. */
        private val title =
            MutableStateFlow(
                manager.state.value
                    .takeIf { it.mode == RecordingMode.Saving }
                    ?.let { defaultWorkoutTitle(it.sport, it.startedAt ?: Instant.now()) }
                    .orEmpty(),
            )
        private val uploading = MutableStateFlow(false)
        private val savedActivityId = MutableStateFlow<String?>(null)
        private val gpsWarmup = GpsWarmup(context)
        val state: StateFlow<RecordingUiState> =
            combine(
                combine(manager.state, gpsWarmup.fix, gpsWarmup.approximateLocation, ::Triple),
                sport,
                title,
                uploading,
                savedActivityId,
            ) { (recording, fix, approximate), selectedSport, activityTitle, isUploading, activityId ->
                RecordingUiState(
                    recording = recording,
                    sport = if (recording.mode == RecordingMode.Idle) selectedSport else recording.sport,
                    title = activityTitle,
                    uploading = isUploading,
                    savedActivityId = activityId,
                    gpsFix = fix,
                    approximateLocation = approximate,
                )
            }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), RecordingUiState())

        fun setSport(value: String) {
            if (manager.state.value.mode == RecordingMode.Idle) sport.value = value
        }

        /** Looks for a position while the record screen is open, before a workout starts. See [stopGpsWarmup]. */
        fun warmUpGps() {
            if (manager.state.value.mode == RecordingMode.Idle) gpsWarmup.start()
        }

        /** The view model outlives the record screen, so the screen calls this when it closes. */
        fun stopGpsWarmup() = gpsWarmup.stop()

        fun start() {
            stopGpsWarmup()
            sendServiceAction(RecordingService.ACTION_START, foreground = true, sport = sport.value)
        }

        fun pause() = sendServiceAction(RecordingService.ACTION_PAUSE)

        fun resume() = sendServiceAction(RecordingService.ACTION_RESUME)

        fun finish() {
            val snapshot = manager.beginSaving() ?: return
            title.value = defaultWorkoutTitle(snapshot.sport, snapshot.startedAt ?: Instant.now())
            uploading.value = false
            savedActivityId.value = null
            viewModelScope.launch {
                val _ =
                    runCatching { liveTracking.tracker.updateState("ended", snapshot) }
                        .logFailure(TAG, "Could not end live tracking")
            }
            sendServiceAction(RecordingService.ACTION_STOP)
        }

        fun setTitle(value: String) {
            if (!uploading.value) title.value = value.take(200)
        }

        fun saveReview() {
            if (manager.state.value.mode != RecordingMode.Saving || uploading.value) return
            val snapshot = manager.state.value
            uploading.value = true
            viewModelScope.launch {
                runCatching {
                    // Not cancellable, so closing the app does not stop halfway through saving.
                    withContext(NonCancellable + Dispatchers.IO) {
                        val directory = File(context.filesDir, "recordings").apply { mkdirs() }
                        val timestamp = snapshot.startedAt ?: Instant.now()
                        val file = File(directory, "kondis-${timestamp.toEpochMilli()}.gpx")
                        gpxWriter.write(file, snapshot, snapshot.sport, title.value)
                        savedActivityId.value =
                            activityRepository.queueRecordedWorkout(file, snapshot, snapshot.sport, title.value)
                        manager.saved()
                    }
                }.logFailure(TAG, "Could not save the recorded workout")
                    .onSuccess {
                        uploading.value = false
                    }.onFailure { error ->
                        uploading.value = false
                        manager.fail(
                            if (error is EmptyRecordingException) {
                                context.tr("no_gps_trace")
                            } else {
                                context.tr("recording_save_failed", error.failureReason())
                            },
                        )
                    }
            }
        }

        fun reset() {
            uploading.value = false
            title.value = ""
            savedActivityId.value = null
            manager.reset()
        }

        fun consumeSavedActivity() {
            savedActivityId.value = null
        }

        fun discard() {
            viewModelScope.launch {
                val _ =
                    runCatching { liveTracking.tracker.discard() }
                        .logFailure(TAG, "Could not discard live tracking")
            }
            sendServiceAction(RecordingService.ACTION_STOP)
            manager.reset()
        }

        fun shareLive() {
            viewModelScope.launch {
                val shared =
                    runCatching { liveTracking.share() }
                        .logFailure(TAG, "Could not share live tracking")
                        .getOrDefault(false)
                if (!shared) {
                    Toast.makeText(context, context.tr("live_tracking_not_shared"), Toast.LENGTH_LONG).show()
                }
            }
        }

        private fun sendServiceAction(
            action: String,
            foreground: Boolean = false,
            sport: String? = null,
        ) {
            val intent =
                Intent(context, RecordingService::class.java)
                    .setAction(action)
                    .apply { sport?.let { putExtra(RecordingService.EXTRA_SPORT, it) } }
            if (foreground) ContextCompat.startForegroundService(context, intent) else context.startService(intent)
        }

        override fun onCleared() {
            stopGpsWarmup()
        }
    }

private const val TAG = "KondisRecording"
