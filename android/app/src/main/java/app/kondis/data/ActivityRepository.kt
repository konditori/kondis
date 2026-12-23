package app.kondis.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Log
import android.util.LruCache
import androidx.annotation.VisibleForTesting
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import app.kondis.data.local.ActivityDao
import app.kondis.data.local.ActivityDetailEntity
import app.kondis.data.local.ActivityEntity
import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.data.remote.CommentCreateRequest
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.AppSettings
import app.kondis.data.settings.SettingsRepository
import app.kondis.model.Activity
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityImage
import app.kondis.model.ActivityImageOrder
import app.kondis.model.ActivityMetrics
import app.kondis.model.ActivityUpdate
import app.kondis.model.BestEffortHistory
import app.kondis.model.MatchedRouteHistory
import app.kondis.model.PhotoChanges
import app.kondis.model.Track
import app.kondis.recording.RecordingState
import app.kondis.sync.WorkoutSyncWorker
import app.kondis.takeout.VideoCapabilities
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.IOException
import java.net.URI
import java.time.Instant
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

data class PageResult(
    val nextCursor: String?,
    val total: Int,
)

/** An activity video's stream: its absolute [url] and the [client] that fetches it with the user's credentials. */
class ActivityVideoSource(
    val url: String,
    val client: OkHttpClient,
)

data class QueuedWorkout(
    val localActivityId: String,
    val title: String,
    val startedAt: String,
    val waitingForServer: Boolean,
    /** Why the server could not import the workout, empty if it did not say. Null while that has not happened. */
    val failure: String? = null,
    /** The server imported the workout, but its activity has been deleted there. */
    val deletedOnServer: Boolean = false,
)

private val Context.uploadFailures by preferencesDataStore(name = "upload_failures")

// What is stored there for a workout, by its local id.
private fun failureKey(localActivityId: String) = stringPreferencesKey(localActivityId)

private fun failedSinceKey(localActivityId: String) = longPreferencesKey("$localActivityId.since")

private fun deletedKey(localActivityId: String) = booleanPreferencesKey("$localActivityId.deleted")

@Singleton
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ActivityRepository
    @Inject
    constructor(
        @param:ApplicationContext private val context: Context,
        private val activityDao: ActivityDao,
        private val apiFactory: KondisApiFactory,
        private val settingsRepository: SettingsRepository,
        private val json: Json,
    ) {
        @Volatile
        private var videoCapabilitiesCache: Pair<String, VideoCapabilities>? = null

        private companion object {
            const val FEED_PAGE_SIZE = 20
            const val IMAGE_CACHE_SIZE_BYTES = 8 * 1024 * 1024
            val imageCache =
                object : LruCache<String, Bitmap>(IMAGE_CACHE_SIZE_BYTES) {
                    override fun sizeOf(
                        key: String,
                        value: Bitmap,
                    ): Int = value.allocationByteCount
                }
        }

        fun activities(search: String): Flow<List<Activity>> =
            settingsRepository.settings
                .flatMapLatest { settings ->
                    settings.accountKey?.let { activityDao.observeActivities(it, search.trim().lowercase()) }
                        ?: flowOf(emptyList())
                }.map { rows -> rows.mapNotNull { row -> decodeActivity(row.payload) } }

        fun detail(id: String): Flow<ActivityDetail?> =
            settingsRepository.settings
                .flatMapLatest { settings ->
                    settings.accountKey?.let { activityDao.observeDetail(it, id) } ?: flowOf(null)
                }.map { row -> row?.let { decodeDetail(it.payload) } }

        fun queuedWorkouts(): Flow<List<QueuedWorkout>> =
            settingsRepository.settings
                .flatMapLatest { settings ->
                    settings.accountKey?.let(activityDao::observeQueuedWorkouts) ?: flowOf(emptyList())
                }.combine(uploadFailures()) { workouts, failures ->
                    workouts.map {
                        QueuedWorkout(
                            localActivityId = it.localActivityId,
                            title = it.title,
                            startedAt = it.startedAt,
                            waitingForServer = it.uploadStarted,
                            failure = failures[failureKey(it.localActivityId)],
                            deletedOnServer = failures[deletedKey(it.localActivityId)] ?: false,
                        )
                    }
                }

        suspend fun refresh(search: String = ""): PageResult {
            val account = account()
            val response = api(account.settings).feed(limit = FEED_PAGE_SIZE, search = search.trim().ifBlank { null })
            if (search.isBlank()) {
                activityDao.replaceActivities(account.key, response.activities.map { toEntity(it, account.key) })
            } else {
                activityDao.upsertActivities(response.activities.map { toEntity(it, account.key) })
            }
            return PageResult(response.nextCursor, response.total)
        }

        suspend fun loadMore(
            cursor: String,
            search: String = "",
        ): PageResult {
            val account = account()
            val response =
                api(
                    account.settings,
                ).feed(
                    cursor = cursor,
                    limit = FEED_PAGE_SIZE,
                    search =
                        search.trim().ifBlank {
                            null
                        },
                )
            activityDao.upsertActivities(response.activities.map { toEntity(it, account.key) })
            return PageResult(response.nextCursor, response.total)
        }

        suspend fun refreshDetail(id: String) {
            val account = account()
            val detail = api(account.settings).activity(id)
            // The detail response contains every computed effort, while the feed response contains
            // the curated medal summary and its total. Retain the latter so opening a detail cannot
            // turn ordinary best efforts into medals in the feed.
            val existing = activityDao.activity(account.key, id)?.let { decodeActivity(it.payload) }
            activityDao.upsertActivities(
                listOf(
                    toEntity(
                        detail
                            .summary()
                            .copy(
                                topBestEfforts = existing?.topBestEfforts,
                                achievementCount = existing?.achievementCount,
                            ),
                        account.key,
                    ),
                ),
            )
            activityDao.upsertDetail(
                ActivityDetailEntity(
                    accountKey = account.key,
                    id = detail.id,
                    payload = json.encodeToString(ActivityDetail.serializer(), detail),
                    cachedAt = System.currentTimeMillis(),
                ),
            )
        }

        suspend fun setLiked(
            id: String,
            liked: Boolean,
        ) {
            if (liked) api().like(id) else api().unlike(id)
            refreshDetail(id)
        }

        suspend fun comments(id: String) = api().comments(id)

        suspend fun addComment(
            id: String,
            body: String,
        ) {
            api().comment(id, CommentCreateRequest(body))
            refreshDetail(id)
        }

        suspend fun updateActivity(
            id: String,
            update: ActivityUpdate,
        ) {
            api().updateActivity(id, update)
            refreshDetail(id)
        }

        /** The signed-in athlete's id, or null before the server has said. */
        suspend fun ownId(): String? = settingsRepository.settings.first().accountId

        /** Deletes the photos the athlete removed, then gives the moved ones their new places. */
        suspend fun applyPhotoChanges(
            id: String,
            changes: PhotoChanges,
        ) {
            val api = api()
            try {
                changes.remove.forEach { imageId -> api.deleteActivityImage(id, imageId) }
                changes.reorder.forEach { (imageId, sortOrder) ->
                    api.updateActivityImage(id, imageId, ActivityImageOrder(sortOrder))
                }
            } finally {
                refreshDetail(id)
            }
        }

        suspend fun deleteActivity(id: String) {
            val account = account()
            api(account.settings).deleteActivity(id)
            activityDao.deleteActivity(account.key, id)
            activityDao.deleteDetail(account.key, id)
        }

        suspend fun matchedRoutes(id: String): MatchedRouteHistory = api().matchedRoutes(id)

        suspend fun bestEfforts(
            sport: String,
            type: String,
        ): BestEffortHistory = api().bestEfforts(sport, type)

        /** Uploads the photos in order and returns them as the server took them, most still being processed. */
        suspend fun uploadImages(
            activityId: String,
            uris: List<Uri>,
        ): List<ActivityImage> {
            val uploaded =
                uris.mapNotNull { uri ->
                    val bytes =
                        withContext(Dispatchers.IO) {
                            context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                        } ?: return@mapNotNull null
                    val mimeType = context.contentResolver.getType(uri) ?: "image/jpeg"
                    val body = bytes.toRequestBody(mimeType.toMediaType())
                    // Without an extension the server names the photo after its media type instead.
                    val name = uri.lastPathSegment?.substringAfterLast('/')?.takeIf { '.' in it }
                    api().uploadActivityImage(activityId, body, filename = name)
                }
            refreshDetail(activityId)
            return uploaded
        }

        suspend fun loadActivityImage(path: String): Bitmap? {
            val settings = settingsRepository.settings.first()
            val url =
                runCatching { URI(settings.serverUrl).resolve(path).toString() }
                    .logFailure(TAG, "Could not resolve activity image $path")
                    .getOrNull() ?: return null
            imageCache.get(url)?.let { return it }
            return runCatching {
                withContext(Dispatchers.IO) {
                    apiFactory.create(settings).activityImage(url).use { body ->
                        val bytes = body.bytes()
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.also { imageCache.put(url, it) }
                    }
                }
            }.logFailure(TAG, "Could not load activity image $url").getOrNull()
        }

        /**
         * Whether and how the server takes videos, asked once per server and kept: the detail screen asks when it
         * opens, and the upload checks the size limit against it. Null when the server cannot be asked right now;
         * a server from before videos answers with them disabled.
         */
        suspend fun videoCapabilities(refresh: Boolean = false): VideoCapabilities? {
            val serverUrl = settingsRepository.settings.first().serverUrl
            videoCapabilitiesCache?.takeIf { !refresh && it.first == serverUrl }?.let { return it.second }
            val capabilities =
                runCatching { api().capabilities() }
                    .logFailure(TAG, "Could not read the server's upload capabilities")
                    .getOrNull() ?: return videoCapabilitiesCache?.takeIf { it.first == serverUrl }?.second
            val video = capabilities.uploads?.video ?: VideoCapabilities(enabled = false)
            videoCapabilitiesCache = serverUrl to video
            return video
        }

        /** The media type the picker gave [uri], such as `video/mp4`, or null when the provider does not say. */
        fun mediaType(uri: Uri): String? =
            runCatching { context.contentResolver.getType(uri) }
                .logFailure(TAG, "Could not read the picked item's type")
                .getOrNull()

        /**
         * Where to stream a video from: its [path] on the signed-in server, with a client that sends the session's
         * credentials there and nowhere else. Null for a path that leads off the server.
         */
        suspend fun activityVideoSource(path: String): ActivityVideoSource? {
            val settings = settingsRepository.settings.first()
            val server = runCatching { URI(settings.serverUrl) }.getOrNull() ?: return null
            val url =
                runCatching { server.resolve(path) }
                    .logFailure(TAG, "Could not resolve activity video $path")
                    .getOrNull() ?: return null
            if (url.scheme != server.scheme || url.host != server.host || url.port != server.port) {
                Log.w(TAG, "Not playing a video from another server: $url")
                return null
            }
            return ActivityVideoSource(url.toString(), apiFactory.mediaClient(settings))
        }

        /** Stores the workout before any network request, so it cannot be lost while offline. */
        suspend fun queueRecordedWorkout(
            file: File,
            recording: RecordingState,
            sport: String,
            title: String,
        ): String {
            val account = account()
            val localId = "local-${UUID.randomUUID()}"
            val startedAt = recording.startedAt ?: Instant.now()
            val savedAt = Instant.now()
            val activity =
                Activity(
                    id = localId,
                    sport = sport,
                    name = title.ifBlank { null },
                    description = null,
                    excludeFromRankings = false,
                    startedAt = startedAt.toString(),
                    timezoneOffsetMinutes =
                        java.util.TimeZone
                            .getDefault()
                            .getOffset(startedAt.toEpochMilli()) / 60_000,
                    metrics = localMetrics(recording),
                    createdAt = savedAt.toString(),
                    updatedAt = savedAt.toString(),
                    track = Track("LineString", recording.points.map { listOf(it.longitude, it.latitude) }),
                )
            val detail =
                ActivityDetail(
                    id = activity.id,
                    sport = activity.sport,
                    name = activity.name,
                    description = null,
                    excludeFromRankings = false,
                    startedAt = activity.startedAt,
                    timezoneOffsetMinutes = activity.timezoneOffsetMinutes,
                    metrics = activity.metrics,
                    createdAt = activity.createdAt,
                    updatedAt = activity.updatedAt,
                    track = activity.track,
                    analysis = null,
                    bestEfforts = null,
                    matchedRouteCount = null,
                )
            activityDao.saveQueuedWorkout(
                activity = toEntity(activity, account.key, isLocal = true),
                detail =
                    ActivityDetailEntity(
                        accountKey = account.key,
                        id = localId,
                        payload = json.encodeToString(ActivityDetail.serializer(), detail),
                        cachedAt = System.currentTimeMillis(),
                    ),
                workout =
                    QueuedWorkoutEntity(
                        accountKey = account.key,
                        localActivityId = localId,
                        gpxPath = file.absolutePath,
                        title = title,
                        startedAt = activity.startedAt,
                    ),
            )
            requestQueuedWorkoutSync()
            return localId
        }

        fun requestQueuedWorkoutSync() {
            val request =
                OneTimeWorkRequestBuilder<WorkoutSyncWorker>()
                    .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, java.time.Duration.ofSeconds(30))
                    .build()
            WorkManager
                .getInstance(context)
                .enqueueUniqueWork(WORKOUT_SYNC_WORK_NAME, ExistingWorkPolicy.KEEP, request)
        }

        /**
         * Returns true while a workout remains that WorkManager should retry later. One the server could not import
         * stays queued with its GPX, and is only asked for again on the next sync.
         */
        suspend fun syncQueuedWorkouts(): Boolean {
            val account = accountOrNull() ?: return false
            val failed = mutableSetOf<String>()
            for (workout in activityDao.queuedWorkouts(account.key)) {
                if (!workout.uploadStarted) {
                    if (!File(workout.gpxPath).exists()) continue
                    try {
                        api(account.settings).uploadWorkout(workout)
                        activityDao.markUploadStarted(account.key, workout.localActivityId)
                    } catch (error: CancellationException) {
                        throw error
                    } catch (error: Exception) {
                        logFailure(TAG, "Could not upload a queued workout", error)
                        return true
                    }
                }
                try {
                    val remoteApi = api(account.settings)
                    val remoteId =
                        when (val outcome = remoteApi.awaitWorkout(workout)) {
                            is UploadOutcome.Stored -> {
                                outcome.activityId
                            }

                            is UploadOutcome.Failed -> {
                                if (!isFinal(workout.localActivityId, outcome)) continue
                                failed += workout.localActivityId
                                continue
                            }

                            UploadOutcome.Deleted -> {
                                val _ =
                                    context.uploadFailures.edit {
                                        it.remove(failureKey(workout.localActivityId))
                                        it[deletedKey(workout.localActivityId)] = true
                                    }
                                failed += workout.localActivityId
                                continue
                            }

                            UploadOutcome.Waiting -> {
                                continue
                            }
                        }
                    var detail = remoteApi.activity(remoteId)
                    if (workout.title.isNotBlank() && detail.name.isNullOrBlank()) {
                        detail =
                            detail.copy(
                                name = remoteApi.updateActivity(remoteId, ActivityUpdate(name = workout.title)).name,
                            )
                    }
                    activityDao.replaceQueuedWorkout(
                        accountKey = account.key,
                        localActivityId = workout.localActivityId,
                        activity = toEntity(detail.summary(), account.key),
                        detail =
                            ActivityDetailEntity(
                                accountKey = account.key,
                                id = detail.id,
                                payload = json.encodeToString(ActivityDetail.serializer(), detail),
                                cachedAt = System.currentTimeMillis(),
                            ),
                    )
                    File(workout.gpxPath).delete()
                    val _ =
                        context.uploadFailures.edit {
                            it.remove(failureKey(workout.localActivityId))
                            it.remove(failedSinceKey(workout.localActivityId))
                            it.remove(deletedKey(workout.localActivityId))
                        }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    logFailure(TAG, "Could not match an uploaded workout to its activity", error)
                    return true
                }
            }
            return activityDao.queuedWorkouts(account.key).any { it.localActivityId !in failed }
        }

        @VisibleForTesting
        internal var now: () -> Long = System::currentTimeMillis

        /** What went wrong with workouts on the server. */
        private fun uploadFailures(): Flow<Preferences> =
            context.uploadFailures.data.catch { error ->
                if (error !is IOException) throw error
                logFailure(TAG, "Could not read which uploads failed", error)
                emit(emptyPreferences())
            }

        /**
         * Notes that the server could not import a workout, for the user to see. The server itself tries a file a few
         * times in the first half minute or so, so a failure is final only when it is still there a while later.
         */
        private suspend fun isFinal(
            localActivityId: String,
            outcome: UploadOutcome.Failed,
        ): Boolean {
            val failures =
                context.uploadFailures.edit {
                    it[failureKey(localActivityId)] = outcome.reason
                    if (failedSinceKey(localActivityId) !in it) it[failedSinceKey(localActivityId)] = now()
                }
            return now() - (failures[failedSinceKey(localActivityId)] ?: now()) >= SERVER_RETRIES_MS
        }

        suspend fun checkConnection() {
            api().activities(limit = 1)
        }

        suspend fun logout() {
            api().logout()
        }

        private suspend fun account(): AccountScope = accountOrNull() ?: error("Sign in before accessing account data")

        private suspend fun accountOrNull(): AccountScope? {
            val settings = settingsRepository.settings.first()
            val key = settings.accountKey ?: return null
            if (settings.accessToken == null) return null
            return AccountScope(key, settings)
        }

        private suspend fun api() = api(account().settings)

        private suspend fun api(settings: AppSettings) = apiFactory.create(settings)

        private fun toEntity(
            activity: Activity,
            accountKey: String,
            isLocal: Boolean = false,
        ) = ActivityEntity(
            accountKey = accountKey,
            id = activity.id,
            startedAt = activity.startedAt,
            searchableText =
                listOf(activity.name, activity.description, activity.sport)
                    .filterNotNull()
                    .joinToString(" ")
                    .lowercase(),
            payload = json.encodeToString(Activity.serializer(), activity),
            isLocal = isLocal,
        )

        private fun localMetrics(recording: RecordingState): ActivityMetrics {
            val elapsed = recording.elapsedSeconds.toDouble()
            val elevations = recording.points.mapNotNull { it.altitude }
            val elevationGain = elevations.zipWithNext().sumOf { (from, to) -> (to - from).coerceAtLeast(0.0) }
            val elevationLoss = elevations.zipWithNext().sumOf { (from, to) -> (from - to).coerceAtLeast(0.0) }
            return ActivityMetrics(
                elapsedTime = elapsed,
                movingTime = elapsed,
                distance = recording.distanceMeters,
                elevationGain = elevationGain.takeIf { elevations.size > 1 },
                elevationLoss = elevationLoss.takeIf { elevations.size > 1 },
                avgSpeed = if (elapsed > 0) recording.distanceMeters / elapsed else null,
                maxSpeed = null,
                avgHr = null,
                maxHr = null,
                avgCadence = null,
                maxCadence = null,
                avgPower = null,
                maxPower = null,
                normalizedPower = null,
                calories = null,
            )
        }

        private fun decodeActivity(payload: String): Activity? =
            runCatching {
                json.decodeFromString(Activity.serializer(), payload)
            }.logFailure(TAG, "Could not decode a cached activity").getOrNull()

        private fun decodeDetail(payload: String): ActivityDetail? =
            runCatching {
                json.decodeFromString(ActivityDetail.serializer(), payload)
            }.logFailure(TAG, "Could not decode a cached activity detail").getOrNull()
    }

private data class AccountScope(
    val key: String,
    val settings: AppSettings,
)

private const val WORKOUT_SYNC_WORK_NAME = "queued-workout-sync"

/** How long the server may still be trying to import a file by itself. */
private const val SERVER_RETRIES_MS = 60_000L

private const val TAG = "KondisActivities"
