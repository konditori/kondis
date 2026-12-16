package app.kondis.data.remote

import android.util.Log
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.logFailure
import app.kondis.data.settings.AppSettings
import app.kondis.data.settings.SettingsRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

data class RealtimeActivityEvent(
    val type: String,
    val activityId: String,
    val revision: Int? = null,
    /** A strength workout's status: active, finished or discarded. */
    val status: String? = null,
)

@Singleton
class ActivityEventClient
    @Inject
    constructor(
        private val apiFactory: KondisApiFactory,
        private val settingsRepository: SettingsRepository,
        private val externalAuthManager: ExternalAuthManager,
        private val httpClient: OkHttpClient,
        private val json: Json,
    ) {
        companion object {
            private const val TAG = "ActivityEventClient"
        }

        fun observeStrength(): Flow<RealtimeActivityEvent> = observe(null)

        fun observe(activityId: String?): Flow<RealtimeActivityEvent> =
            callbackFlow {
                val worker =
                    launch(Dispatchers.IO) {
                        while (isActive) {
                            try {
                                val settings = settingsRepository.settings.first()
                                val externalAccessToken = externalAuthManager.freshAccessTokenOrNull()
                                val ticket =
                                    apiFactory
                                        .create(
                                            settings.serverUrl,
                                            settings.accessToken,
                                            externalAccessToken,
                                        ).activityEventsTicket()
                                        .token
                                val closed = CompletableDeferred<Unit>()
                                val request =
                                    Request
                                        .Builder()
                                        .url(socketUrl(settings, ticket))
                                        .apply {
                                            header("Origin", settings.serverUrl.trimEnd('/'))
                                            settings.accessToken?.let {
                                                header("X-Kondis-Authorization", "Bearer $it")
                                            }
                                            externalAccessToken?.let { header("Authorization", "Bearer $it") }
                                        }.build()
                                val socket =
                                    httpClient
                                        .newBuilder()
                                        .readTimeout(0, TimeUnit.MILLISECONDS)
                                        .build()
                                        .newWebSocket(
                                            request,
                                            object : WebSocketListener() {
                                                override fun onOpen(
                                                    webSocket: WebSocket,
                                                    response: okhttp3.Response,
                                                ) {
                                                    Log.d(TAG, "Connected to activity events for $activityId")
                                                    if (activityId == null) {
                                                        trySend(RealtimeActivityEvent("connected", ""))
                                                    } else {
                                                        webSocket.send(
                                                            "{\"type\":\"activity.subscribe\",\"activityId\":\"$activityId\"}",
                                                        )
                                                    }
                                                }

                                                override fun onMessage(
                                                    webSocket: WebSocket,
                                                    text: String,
                                                ) {
                                                    parse(text)?.let { event ->
                                                        val strength =
                                                            event.type == "strength-workout.updated" ||
                                                                event.type == "live-strength.updated"
                                                        if (strength == (activityId == null)) trySend(event)
                                                    }
                                                }

                                                override fun onClosed(
                                                    webSocket: WebSocket,
                                                    code: Int,
                                                    reason: String,
                                                ) {
                                                    closed.complete(Unit)
                                                }

                                                override fun onFailure(
                                                    webSocket: WebSocket,
                                                    t: Throwable,
                                                    response: okhttp3.Response?,
                                                ) {
                                                    Log.w(
                                                        TAG,
                                                        "Activity events connection failed (HTTP ${response?.code ?: "none"})",
                                                        t,
                                                    )
                                                    closed.complete(Unit)
                                                }
                                            },
                                        )
                                try {
                                    closed.await()
                                } finally {
                                    socket.cancel()
                                }
                            } catch (error: CancellationException) {
                                throw error
                            } catch (error: Throwable) {
                                Log.w(TAG, "Could not set up activity events connection", error)
                            }
                            delay(1_000)
                        }
                    }
                awaitClose { worker.cancel() }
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
                    val progress = root["live"]?.jsonObject?.get("progress")?.jsonObject ?: return null
                    val workoutId = progress["workoutId"]?.jsonPrimitive?.content ?: return null
                    return RealtimeActivityEvent(type, workoutId)
                }
                val id =
                    root["activity"]
                        ?.jsonObject
                        ?.get("id")
                        ?.jsonPrimitive
                        ?.content ?: return null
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
                    RealtimeActivityEvent(type, id)
                } else {
                    null
                }
            }.logFailure(TAG, "Could not parse an activity event").getOrNull()

        private fun socketUrl(
            settings: AppSettings,
            ticket: String,
        ): String {
            val base = settings.serverUrl.toHttpUrlOrThrow()
            return base
                .newBuilder()
                .addPathSegment("events")
                .addQueryParameter("ticket", ticket)
                .build()
                .toString()
        }
    }

private fun String.toHttpUrlOrThrow(): okhttp3.HttpUrl = toHttpUrlOrNull() ?: error("Invalid server URL")
