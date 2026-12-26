package app.kondis.recording

import app.kondis.data.remote.KondisApi
import app.kondis.data.remote.LiveActivityCreateRequest
import app.kondis.data.remote.LiveActivityPointsRequest
import app.kondis.data.remote.LiveActivityStateRequest
import app.kondis.data.remote.LivePointRequest
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.util.UUID

/**
 * Mirrors a recording to the server so that others can follow it: creates the live activity, sends new points in
 * numbered batches, and reports pauses and the end. [now] is a clock in milliseconds that never goes backwards.
 * [restored] is the recording that was in progress when the app was last closed, which goes on in the same live
 * activity.
 */
class LiveTracker(
    private val api: suspend () -> KondisApi,
    private val now: () -> Long,
    restored: RecordingState = RecordingState(),
) {
    /** The live activity on the server, once it exists. */
    val liveActivityId: String? get() = session?.id

    @Volatile
    private var session: Session? = null

    @Volatile
    private var pendingStart: PendingStart? =
        if (restored.mode.isActive && restored.startedAt != null && restored.liveSessionId != null) {
            PendingStart(restored.sport, restored.startedAt, restored.liveSessionId, restored = true)
        } else {
            null
        }

    /** Calls that send points run one at a time, so two never send the same ones or create two live activities. */
    private val sending = Mutex()

    @Volatile
    private var nextSyncAt = 0L
    private var retryDelay = SYNC_INTERVAL_MS

    suspend fun start(
        sport: String,
        startedAt: Instant,
        clientSessionId: String = UUID.randomUUID().toString(),
    ) {
        sending.withLock {
            session = null
            pendingStart = PendingStart(sport, startedAt, clientSessionId)
            retryDelay = SYNC_INTERVAL_MS
            paced { api -> pendingStart?.let { create(api, it) } }
        }
    }

    /** Whether [sync] has something to send, and the last attempt was long enough ago. */
    fun syncDue(recording: RecordingState): Boolean {
        if (sending.isLocked || now() < nextSyncAt) return false
        val current = session ?: return pendingStart != null
        return current.sentPointCount < recording.points.size
    }

    /** Sends every point the server does not have yet, unless another call is already sending. */
    suspend fun sync(recording: RecordingState) {
        if (!sending.tryLock()) return
        try {
            paced { api -> sendPoints(api, recording) }
        } finally {
            sending.unlock()
        }
    }

    /** Calls the server, then schedules the next sync: later each time while calls keep failing. */
    private suspend fun paced(send: suspend (KondisApi) -> Unit) {
        var sent = false
        try {
            send(api())
            sent = true
        } finally {
            if (sent) retryDelay = SYNC_INTERVAL_MS
            nextSyncAt = now() + retryDelay
            if (!sent) retryDelay = minOf(retryDelay * 2, MAX_RETRY_DELAY_MS)
        }
    }

    private suspend fun create(
        api: KondisApi,
        start: PendingStart,
    ) {
        val response =
            api.createLiveActivity(
                LiveActivityCreateRequest(
                    clientSessionId = start.clientSessionId,
                    sport = start.sport,
                    startedAt = start.startedAt.toString(),
                ),
            )
        session = Session(response.id, response.lastSequence)
    }

    /** Sends the points the server does not have yet, in batches. */
    private suspend fun sendPoints(
        api: KondisApi,
        recording: RecordingState,
    ) {
        if (session == null) pendingStart?.let { create(api, it) }
        while (true) {
            val current = session ?: return
            val sent = current.sentPointCount
            if (sent >= recording.points.size) return
            val batch = recording.points.subList(sent, minOf(sent + MAX_BATCH_SIZE, recording.points.size))
            val response =
                api.uploadLivePoints(
                    current.id,
                    LiveActivityPointsRequest(
                        points =
                            batch.mapIndexed { index, point ->
                                LivePointRequest(
                                    sequence = sent + index + 1,
                                    recordedAt = point.recordedAt.toString(),
                                    latitude = point.latitude,
                                    longitude = point.longitude,
                                    altitude = point.altitude,
                                    accuracyMeters = point.accuracyMeters,
                                )
                            },
                        elapsedSeconds = recording.elapsedSeconds,
                        distanceMeters = recording.distanceMeters,
                    ),
                )
            session = current.copy(sentPointCount = maxOf(sent + batch.size, response.lastSequence))
        }
    }

    suspend fun updateState(
        status: String,
        recording: RecordingState,
    ) {
        sending.withLock {
            paced { api ->
                sendPoints(api, recording)
                session?.let {
                    api.updateLiveActivity(
                        it.id,
                        LiveActivityStateRequest(status, recording.elapsedSeconds, recording.distanceMeters),
                    )
                }
            }
        }
    }

    suspend fun discard() {
        sending.withLock {
            val start = pendingStart
            pendingStart = null
            // The live activity is probably on the server already, but its id is not known here yet.
            if (session == null && start?.restored == true) create(api(), start)
            val current = session ?: return
            api().discardLiveActivity(current.id)
            session = null
        }
    }

    private data class Session(
        val id: String,
        val sentPointCount: Int,
    )

    private data class PendingStart(
        val sport: String,
        val startedAt: Instant,
        /** Kept across retries: a create whose answer was lost finds the same live activity again. */
        val clientSessionId: String,
        val restored: Boolean = false,
    )

    private companion object {
        /** The most the server takes at once. */
        const val MAX_BATCH_SIZE = 100
        const val SYNC_INTERVAL_MS = 10_000L
        const val MAX_RETRY_DELAY_MS = 60_000L
    }
}
