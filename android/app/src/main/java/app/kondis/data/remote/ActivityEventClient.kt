package app.kondis.data.remote

import android.util.Log
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.logFailure
import app.kondis.data.settings.SettingsRepository
import app.kondis.strength.StrengthLiveActivity
import app.kondis.strength.StrengthLiveProgress
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.flow.shareIn
import kotlinx.coroutines.flow.transformLatest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.random.Random
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource

data class RealtimeActivityEvent(
    val type: String,
    val activityId: String,
    val revision: Int? = null,
    /** A strength workout's status: active, finished or discarded. */
    val status: String? = null,
    /** What a live-strength event says about the live workout. It names no athlete. */
    val live: StrengthLiveActivity? = null,
    /** The activity's new like count, with a like event. It does not say whose like changed. */
    val likeCount: Int? = null,
)

/**
 * The server's events, over one connection that every screen shares. It is open while some screen listens and the
 * app is showing, so not in the background or while a recording runs with the screen off.
 *
 * Both flows begin with a "connected" event once the connection is open, and repeat it when a lost one is back:
 * events may have been missed in between.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@Singleton
class ActivityEventClient
    @Inject
    constructor(
        private val apiFactory: KondisApiFactory,
        private val settingsRepository: SettingsRepository,
        private val externalAuthManager: ExternalAuthManager,
        private val httpClient: OkHttpClient,
        private val json: Json,
        private val app: Lifecycle = ProcessLifecycleOwner.get().lifecycle,
    ) {
        private val socketClient by lazy { httpClient.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).build() }

        @Volatile
        private var connected = false

        private val events: SharedFlow<RealtimeActivityEvent> =
            combine(appShowing(), sessions()) { showing, session -> session.takeIf { showing } }
                .distinctUntilChanged()
                .flatMapLatest { session -> session?.let(::connection) ?: emptyFlow() }
                .shareIn(
                    CoroutineScope(SupervisorJob() + Dispatchers.IO),
                    SharingStarted.WhileSubscribed(KEEP_OPEN.inWholeMilliseconds),
                )

        /** Changes to strength workouts, the lifter's own and live ones. */
        fun observeStrength(): Flow<RealtimeActivityEvent> =
            listen { it.type == "strength-workout.updated" || it.type == "live-strength.updated" }

        /** Changes to one activity. */
        fun observe(activityId: String): Flow<RealtimeActivityEvent> =
            listen { it.type.startsWith("activity.") && it.activityId == activityId }

        private fun listen(wanted: (RealtimeActivityEvent) -> Boolean): Flow<RealtimeActivityEvent> =
            events
                .onSubscription { if (connected) emit(CONNECTED) }
                .filter { it == CONNECTED || wanted(it) }
                // A screen that is busy with one event must not hold up the others.
                .buffer(Channel.UNLIMITED)

        /** Whether the app is on screen. Leaving it only counts after a while, for a short trip to another app. */
        private fun appShowing(): Flow<Boolean> =
            app.currentStateFlow
                .map { it.isAtLeast(Lifecycle.State.STARTED) }
                .distinctUntilChanged()
                .transformLatest { showing ->
                    if (!showing) delay(KEEP_OPEN)
                    emit(showing)
                }

        /**
         * The signed-in server and session, or null when signed out. Changing the server drops the account along with
         * the address and the token only after that, so a token without an account may be another server's.
         */
        private fun sessions(): Flow<Session?> =
            settingsRepository.settings
                .map { settings ->
                    settings.accessToken
                        ?.takeIf { settings.accountId != null }
                        ?.let { Session(settings.serverUrl, it) }
                }.distinctUntilChanged()

        /** Holds a connection, and opens it again whenever it closes. */
        private fun connection(session: Session): Flow<RealtimeActivityEvent> =
            channelFlow {
                var failures = 0
                while (true) {
                    try {
                        if (connect(session, channel) >= STABLE_AFTER) failures = 0
                    } catch (error: CancellationException) {
                        throw error
                    } catch (error: Exception) {
                        Log.w(TAG, "Could not set up activity events connection", error)
                    }
                    delay(reconnectDelay(failures++))
                }
            }

        /** Opens a connection, waits until it has closed, and returns how long it was open. */
        private suspend fun connect(
            session: Session,
            events: SendChannel<RealtimeActivityEvent>,
        ): Duration {
            val externalAccessToken = externalAuthManager.freshAccessTokenOrNull()
            val ticket =
                apiFactory
                    .create(session.serverUrl, session.accessToken, externalAccessToken)
                    .activityEventsTicket()
                    .token
            val opened = AtomicReference<TimeMark>()
            val closed = CompletableDeferred<Unit>()
            val request =
                Request
                    .Builder()
                    .url(socketUrl(session.serverUrl, ticket))
                    .header("Origin", session.serverUrl.trimEnd('/'))
                    .header("X-Kondis-Authorization", "Bearer ${session.accessToken}")
                    .apply { externalAccessToken?.let { header("Authorization", "Bearer $it") } }
                    .build()
            val socket =
                socketClient.newWebSocket(
                    request,
                    object : WebSocketListener() {
                        override fun onOpen(
                            webSocket: WebSocket,
                            response: Response,
                        ) {
                            Log.d(TAG, "Connected to activity events")
                            opened.set(TimeSource.Monotonic.markNow())
                            connected = true
                            events.trySend(CONNECTED)
                        }

                        override fun onMessage(
                            webSocket: WebSocket,
                            text: String,
                        ) {
                            parse(text)?.let(events::trySend)
                        }

                        // The server is closing, and nothing more comes; onClosed would wait for this side to close too.
                        override fun onClosing(
                            webSocket: WebSocket,
                            code: Int,
                            reason: String,
                        ) {
                            closed.complete(Unit)
                        }

                        override fun onFailure(
                            webSocket: WebSocket,
                            t: Throwable,
                            response: Response?,
                        ) {
                            Log.w(TAG, "Activity events connection failed (HTTP ${response?.code ?: "none"})", t)
                            closed.complete(Unit)
                        }
                    },
                )
            try {
                closed.await()
            } finally {
                connected = false
                socket.cancel()
            }
            return opened.get()?.elapsedNow() ?: Duration.ZERO
        }

        private fun parse(payload: String): RealtimeActivityEvent? =
            runCatching {
                val root = json.parseToJsonElement(payload).jsonObject
                val type = root["type"]?.jsonPrimitive?.content ?: return null
                if (type == "strength-workout.updated") {
                    val workout = root["workout"]?.jsonObject ?: return null
                    val workoutId = workout["id"]?.jsonPrimitive?.content ?: return null
                    return RealtimeActivityEvent(
                        type,
                        workoutId,
                        workout["revision"]?.jsonPrimitive?.content?.toIntOrNull(),
                        workout["status"]?.jsonPrimitive?.content,
                    )
                }
                if (type == "live-strength.updated") {
                    val live = json.decodeFromJsonElement<LiveStrengthPayload>(root["live"] ?: return null)
                    return RealtimeActivityEvent(
                        type,
                        live.progress.workoutId,
                        live = StrengthLiveActivity(live.id, live.startedAt, live.status, strength = live.progress),
                    )
                }
                val activity = root["activity"]?.jsonObject ?: return null
                val id = activity["id"]?.jsonPrimitive?.content ?: return null
                if (
                    type in
                    setOf(
                        "activity.updated",
                        "activity.comment.created",
                        "activity.comment.updated",
                        "activity.comment.deleted",
                        "activity.like.updated",
                    )
                ) {
                    RealtimeActivityEvent(
                        type,
                        id,
                        likeCount =
                            activity["likeCount"]
                                ?.takeIf { type == "activity.like.updated" }
                                ?.jsonPrimitive
                                ?.content
                                ?.toIntOrNull(),
                    )
                } else {
                    null
                }
            }.logFailure(TAG, "Could not parse an activity event").getOrNull()

        private fun socketUrl(
            serverUrl: String,
            ticket: String,
        ): String =
            serverUrl
                .toHttpUrlOrThrow()
                .newBuilder()
                .addPathSegment("events")
                .addQueryParameter("ticket", ticket)
                .build()
                .toString()

        private data class Session(
            val serverUrl: String,
            val accessToken: String,
        )

        private companion object {
            const val TAG = "ActivityEventClient"
            val CONNECTED = RealtimeActivityEvent("connected", "")

            /** How long the connection outlives the last screen that listens, and the app leaving the screen. */
            val KEEP_OPEN = 5.seconds

            /** A connection that held this long was a working one. */
            val STABLE_AFTER = 10.seconds
        }
    }

@Serializable
private data class LiveStrengthPayload(
    val id: String,
    val status: String,
    val startedAt: String,
    val progress: StrengthLiveProgress,
)

/** The wait after [failures] failed connections in a row: about a second at first, then doubling to half a minute. */
internal fun reconnectDelay(
    failures: Int,
    random: Random = Random,
): Duration = (1.seconds * (1 shl failures.coerceIn(0, 5))).coerceAtMost(30.seconds) * random.nextDouble(0.5, 1.0)

private fun String.toHttpUrlOrThrow(): okhttp3.HttpUrl = toHttpUrlOrNull() ?: error("Invalid server URL")
