package app.kondis.recording

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.ui.i18n.tr
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.first
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class LiveTrackingRepository
    @Inject
    constructor(
        @param:ApplicationContext private val context: Context,
        private val apiFactory: KondisApiFactory,
        private val settingsRepository: SettingsRepository,
        recordingManager: RecordingManager,
    ) {
        private val tracker =
            LiveTracker(
                api = { apiFactory.create(settingsRepository.settings.first()) },
                now = SystemClock::elapsedRealtime,
                restored = recordingManager.state.value,
            )

        suspend fun start(recording: RecordingState) {
            val startedAt = recording.startedAt ?: return
            val clientSessionId = recording.liveSessionId ?: return
            tracker.start(recording.sport, startedAt, clientSessionId)
        }

        fun syncDue(recording: RecordingState): Boolean = tracker.syncDue(recording)

        suspend fun sync(recording: RecordingState) = tracker.sync(recording)

        suspend fun updateState(
            status: String,
            recording: RecordingState,
        ) = tracker.updateState(status, recording)

        suspend fun discard() = tracker.discard()

        /** Opens the share sheet with a link to follow the recording. False while the server has no live activity yet. */
        suspend fun share(): Boolean {
            val id = tracker.liveActivityId ?: return false
            val settings = settingsRepository.settings.first()
            val response = apiFactory.create(settings).createLiveActivityShare(id)
            val appUrl = settings.serverUrl.substringBefore("/api/v1").trimEnd('/')
            val shareIntent =
                Intent(Intent.ACTION_SEND)
                    .setType("text/plain")
                    .putExtra(Intent.EXTRA_TEXT, "$appUrl/live/${response.token}")
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(
                Intent
                    .createChooser(
                        shareIntent,
                        context.tr("share_live_tracking"),
                    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            return true
        }
    }
