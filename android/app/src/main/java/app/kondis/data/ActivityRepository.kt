package app.kondis.data

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.util.Log
import androidx.annotation.VisibleForTesting
import androidx.compose.ui.unit.IntSize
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
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.workDataOf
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
import app.kondis.model.Comment
import app.kondis.model.MatchedRouteHistory
import app.kondis.model.PhotoChanges
import app.kondis.model.Track
import app.kondis.model.send
import app.kondis.recording.RecordingState
import app.kondis.sync.WorkoutSyncWorker
import app.kondis.takeout.VideoCapabilities
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.net.URI
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import javax.inject.Inject
import javax.inject.Singleton

data class PageResult(
    val nextCursor: String?,
    val total: Int,
)

/** The newest cached activities, and whether the cache holds [more] than those. */
data class CachedActivities(
    val activities: List<Activity> = emptyList(),
    val more: Boolean = false,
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
        private val images: ImageLoader,
    ) {
        @Volatile
        private var videoCapabilitiesCache: Pair<String, VideoCapabilities>? = null

        /**
         * The likes on their way to the server, at most one for an activity. They are shown over the cached
         * activities and never stored, so whatever is stored meanwhile is what shows when one fails.
         */
        private val unansweredLikes = MutableStateFlow(emptyList<LikeChange>())

        /**
         * The likes answered, and the counts live events brought, since the app started. A request that was under
         * way meanwhile may bring the state from before one, so it applies those again.
         */
        private val likes = CopyOnWriteArrayList<LikeChange>()

        /** Held to store a like or a server's answer, so that no like falls between the two. */
        private val likeLock = Mutex()

        /** Held while queued workouts are sent, so that none is sent twice at once. */
        private val sending = Mutex()

        companion object {
            const val FEED_PAGE_SIZE = 20
        }

        /**
         * The newest cached activities that match [search], as many as [limit] says. An activity that did not change
         * stays the same object from one emission to the next.
         */
        fun activities(
            search: String,
            limit: Flow<Int>,
        ): Flow<CachedActivities> =
            settingsRepository.settings
                .map { it.accountKey }
                .distinctUntilChanged()
                .flatMapLatest { account ->
                    if (account == null) return@flatMapLatest flowOf(CachedActivities())
                    var decoded = emptyMap<String, Pair<String, Activity?>>()
                    // An answered like is stored before it leaves [unansweredLikes], so rows read after that have it.
                    combine(limit, unansweredLikes, ::Pair)
                        .flatMapLatest { (shown, likes) ->
                            // One row past the limit tells whether there are more.
                            activityDao
                                .observeActivities(account, search.trim().lowercase(), shown + 1)
                                .map { rows -> Triple(rows.take(shown), rows.size > shown, likes) }
                        }.map { (rows, more, likes) ->
                            decoded =
                                rows.associate { row ->
                                    row.id to
                                        (
                                            decoded[row.id]?.takeIf { it.first == row.payload }
                                                ?: (row.payload to decodeActivity(row.payload))
                                        )
                                }
                            CachedActivities(
                                decoded.values.mapNotNull { (_, activity) ->
                                    activity?.let { likes.of(account, it.id)?.applyTo(it) ?: it }
                                },
                                more,
                            )
                        }
                }.flowOn(Dispatchers.Default)

        /** The account signed in, and each one after it; null while there is none. */
        fun accounts(): Flow<String?> = settingsRepository.settings.map { it.accountKey }.distinctUntilChanged()

        /**
         * An activity's stored detail, null when there is none. Another account does not see the last one's while the
         * database looks for its own: that query waits for the one before it, which cannot be stopped halfway.
         */
        fun detail(id: String): Flow<ActivityDetail?> {
            val accounts = accounts()
            val details =
                accounts
                    .flatMapLatest { account ->
                        if (account == null) return@flatMapLatest flowOf(null to null)
                        var decoded: Pair<ActivityDetailEntity, ActivityDetail?>? = null
                        unansweredLikes
                            .map { it.of(account, id) }
                            .distinctUntilChanged()
                            .flatMapLatest { like ->
                                activityDao
                                    .observeDetail(account, id)
                                    // Room emits again when any activity's detail is stored.
                                    .distinctUntilChanged()
                                    .map { row -> row to like }
                            }.map { (row, like) ->
                                // A recording's detail takes a while to decode, and a like changes nothing else in it.
                                decoded =
                                    decoded?.takeIf { it.first == row }
                                        ?: row?.let { it to decodeDetail(it.payload) }
                                account to decoded?.second?.let { like?.applyTo(it) ?: it }
                            }
                    }.flowOn(Dispatchers.Default)
            return accounts
                .combine(details) { account, (of, detail) -> detail.takeIf { of == account } }
                .distinctUntilChanged()
        }

        /**
         * The feed's copy of an activity, null when there is none. It stays when the feed drops the activity, but not
         * when the account changes. Then it goes at once: a query for the last account cannot be stopped halfway, and
         * the next account's rows wait for it.
         */
        fun feedCopy(id: String): Flow<Activity?> {
            val accounts = accounts()
            val copies =
                accounts
                    .flatMapLatest { account ->
                        if (account == null) return@flatMapLatest emptyFlow()
                        unansweredLikes
                            .map { it.of(account, id) }
                            .distinctUntilChanged()
                            .flatMapLatest { like ->
                                activityDao
                                    .observeActivity(account, id)
                                    // Room emits again when any activity is stored.
                                    .distinctUntilChanged()
                                    .mapNotNull { row -> row?.let { decodeActivity(it.payload) } }
                                    .map { account to (like?.applyTo(it) ?: it) }
                            }
                    }.onStart<Pair<String, Activity>?> { emit(null) }
                    .flowOn(Dispatchers.Default)
            return accounts.combine(copies) { account, copy -> copy?.takeIf { it.first == account }?.second }
        }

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

        /**
         * Loads the first page of the feed. Without a [search] it replaces the cached feed, unless that is no longer
         * [wanted] when the answer is there: then nothing changes, and the result is null.
         */
        suspend fun refresh(
            search: String = "",
            wanted: () -> Boolean = { true },
        ): PageResult? {
            val account = account()
            val answered = likes.size
            val response = api(account.settings).feed(limit = FEED_PAGE_SIZE, search = search.trim().ifBlank { null })
            if (!wanted()) return null
            likeLock.withLock {
                val activities = withLikesSince(answered, response.activities, account.key)
                if (search.isBlank()) {
                    activityDao.replaceActivities(account.key, activities)
                } else {
                    activityDao.upsertActivities(activities)
                }
            }
            return PageResult(response.nextCursor, response.total)
        }

        suspend fun loadMore(
            cursor: String,
            search: String = "",
        ): PageResult {
            val account = account()
            val answered = likes.size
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
            likeLock.withLock {
                activityDao.upsertActivities(withLikesSince(answered, response.activities, account.key))
            }
            return PageResult(response.nextCursor, response.total)
        }

        /** The rows for [activities], with the likes that came after the first [answered] applied. */
        private suspend fun withLikesSince(
            answered: Int,
            activities: List<Activity>,
            accountKey: String,
        ): List<ActivityEntity> {
            val since = likes.drop(answered).filter { it.accountKey == accountKey }.groupBy { it.id }
            return activities.map { activity ->
                toEntity(since[activity.id].orEmpty().fold(activity) { liked, like -> like.applyTo(liked) }, accountKey)
            }
        }

        suspend fun refreshDetail(id: String) {
            val account = account()
            val answered = likes.size
            val response = api(account.settings).activity(id)
            likeLock.withLock {
                val since = likes.drop(answered).filter { it.accountKey == account.key && it.id == id }
                storeDetail(since.fold(response) { liked, like -> like.applyTo(liked) }, account.key)
            }
        }

        /** An activity's track with every recorded point; [detail] has a simplified one. */
        suspend fun recordedTrack(id: String): Track? = api().activityRoute(id).track

        private suspend fun storeDetail(
            detail: ActivityDetail,
            accountKey: String,
        ) {
            // The detail response contains every computed effort, while the feed response contains
            // the curated medal summary and its total. Retain the latter so opening a detail cannot
            // turn ordinary best efforts into medals in the feed. Its simplified track stays too, as long as
            // it is still this route: the detail's has more points.
            changeCachedActivity(accountKey, detail.id) { existing ->
                detail
                    .summary()
                    .copy(
                        topBestEfforts = existing?.topBestEfforts,
                        achievementCount = existing?.achievementCount,
                        track =
                            existing?.track?.takeIf { track -> detail.track?.let(track::simplifies) == true }
                                ?: detail.track,
                    )
            }
            activityDao.upsertDetail(toDetailEntity(detail, accountKey))
        }

        /**
         * Likes or unlikes. The heart and the count change at once, to the server's count when it answers, and back
         * if it does not. Nothing happens while the activity's last like is on its way: two could reach the server
         * in either order. The request goes on when the screen closes, which has shown the like as done.
         */
        suspend fun setLiked(
            id: String,
            liked: Boolean,
        ) = withContext(NonCancellable) {
            val account = account()
            val shown = likeOf(account.key, id, liked)
            if (shown != null) {
                val before = unansweredLikes.getAndUpdate { if (it.of(account.key, id) == null) it + shown else it }
                if (before.of(account.key, id) != null) return@withContext
            }
            try {
                val api = api(account.settings)
                val state = if (liked) api.like(id) else api.unlike(id)
                applyLike(LikeChange(account.key, id, state.liked, state.likeCount))
            } finally {
                if (shown != null) unansweredLikes.update { it - shown }
            }
        }

        /** What the cached activity's likes become with the viewer's own, or null when it is not cached. */
        private suspend fun likeOf(
            accountKey: String,
            id: String,
            liked: Boolean,
        ): LikeChange? {
            val activity =
                activityDao.activity(accountKey, id)?.let { decodeActivity(it.payload) }
                    ?: activityDao.detail(accountKey, id)?.let { decodeDetail(it.payload) }?.summary()
                    ?: return null
            val change =
                if (activity.viewerLiked == liked) {
                    0
                } else if (liked) {
                    1
                } else {
                    -1
                }
            return LikeChange(accountKey, id, liked, (activity.likeCount + change).coerceAtLeast(0))
        }

        /** Stores the like count a live event brought. */
        suspend fun applyLikeCount(
            id: String,
            likeCount: Int,
        ) = applyLike(LikeChange(account().key, id, liked = null, likeCount))

        private suspend fun applyLike(like: LikeChange) =
            likeLock.withLock {
                likes += like
                changeCachedActivity(like.accountKey, like.id) { it?.let(like::applyTo) }
                changeCachedDetail(like.accountKey, like.id, like::applyTo)
            }

        /**
         * Stores what [change] makes of the cached activity, or nothing for null. It starts over when something else
         * was stored in the meantime, such as the server's answer to a refresh.
         */
        private suspend fun changeCachedActivity(
            accountKey: String,
            id: String,
            change: (Activity?) -> Activity?,
        ) = withContext(Dispatchers.Default) {
            do {
                val row = activityDao.activity(accountKey, id)
                val changed = change(row?.let { decodeActivity(it.payload) }) ?: return@withContext
                val updated = toEntity(changed, accountKey)
            } while (updated != row && !activityDao.replaceActivity(row, updated))
        }

        /** As [changeCachedActivity], for the cached detail. Nothing happens when there is none. */
        private suspend fun changeCachedDetail(
            accountKey: String,
            id: String,
            change: (ActivityDetail) -> ActivityDetail,
        ) {
            do {
                val row = activityDao.detail(accountKey, id) ?: return
                val detail = decodeDetail(row.payload) ?: return
                val changed = change(detail)
            } while (changed != detail && !activityDao.replaceDetail(row, toDetailEntity(changed, accountKey)))
        }

        /** A page of an activity's comments, oldest first: the first one, or the one after [cursor]. */
        suspend fun comments(
            id: String,
            cursor: String? = null,
        ) = api().comments(id, cursor)

        /**
         * Posts a comment and counts it. The comment's own live event may have refreshed the activity before the
         * server's answer arrives, so the count is raised from what it was when the comment was sent.
         */
        suspend fun addComment(
            id: String,
            body: String,
        ): Comment {
            val account = account()
            val before = activityDao.detail(account.key, id)?.let { decodeDetail(it.payload) }?.commentCount
            val comment = api(account.settings).comment(id, CommentCreateRequest(body))
            if (before != null) {
                changeCachedActivity(account.key, id) { it?.copy(commentCount = maxOf(it.commentCount, before + 1)) }
                changeCachedDetail(account.key, id) { it.copy(commentCount = maxOf(it.commentCount, before + 1)) }
            }
            return comment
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
                changes.send(
                    remove = { imageId -> api.deleteActivityImage(id, imageId) },
                    reorder = { imageId, sortOrder ->
                        api.updateActivityImage(id, imageId, ActivityImageOrder(sortOrder))
                    },
                )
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

        /** Uploads the photos in order; see [sendPhotos]. */
        suspend fun uploadImages(
            activityId: String,
            photos: List<PickedPhoto>,
        ): SentPhotos {
            val key = account().key
            val sent =
                sendPhotos(photos) { (_, uri) ->
                    val body = readPhoto(uri)
                    // Without an extension the server names the photo after its media type instead.
                    val name = uri.lastPathSegment?.substringAfterLast('/')?.takeIf { '.' in it }
                    // Made anew for each try: the access token may run out during a long batch.
                    val account = accountOrNull()?.takeIf { it.key == key } ?: throw SignedOutException()
                    val api = apiFactory.createForLargeUploads(account.settings)
                    api.uploadActivityImage(activityId, body, filename = name)
                }
            // The photos are there also when this fails. While the server is away it would only delay the message.
            if (sent.failed.unsent.isEmpty()) {
                runCatching { refreshDetail(activityId) }.logFailure(TAG, "Could not refresh the activity")
            }
            return sent
        }

        private suspend fun readPhoto(uri: Uri): RequestBody =
            withContext(Dispatchers.IO) {
                try {
                    val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                    val mimeType = context.contentResolver.getType(uri) ?: "image/jpeg"
                    bytes?.toRequestBody(mimeType.toMediaType())
                } catch (error: IOException) {
                    throw UnreadablePhotoException(error)
                } catch (error: SecurityException) {
                    throw UnreadablePhotoException(error)
                } ?: throw UnreadablePhotoException(null)
            }

        suspend fun loadActivityImage(
            path: String,
            size: IntSize? = null,
        ): Bitmap? = images.load(path, size)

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
                detail = toDetailEntity(detail, account.key),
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
         * While the server cannot be reached, WorkManager tries less and less often, in the end every five hours.
         * Someone who opens the app should not wait for that: run this while it shows, and queued workouts are tried
         * again at once when it opens, and when the queue changes, as after signing in.
         */
        suspend fun retryQueuedWorkoutsWhileShowing() {
            val _ =
                runCatching {
                    queuedWorkouts()
                        .map { workouts -> workouts.map { it.localActivityId } }
                        .distinctUntilChanged()
                        .collect { waiting -> if (waiting.isNotEmpty()) retryQueuedWorkouts() }
                }.logFailure(TAG, "Could not try the queued workouts again")
        }

        /**
         * Tries once now if the sync waits for its next try. The sync itself stays as it is, so whatever happens to
         * this try, the workouts are sent later as if it had never been. One that has not run yet starts by itself once
         * there is a network.
         */
        @VisibleForTesting
        internal suspend fun retryQueuedWorkouts() {
            val workManager = WorkManager.getInstance(context)
            val sync = workManager.getWorkInfosForUniqueWorkFlow(WORKOUT_SYNC_WORK_NAME).first().singleOrNull()
            if (sync?.state != WorkInfo.State.ENQUEUED || sync.runAttemptCount == 0) return
            val request =
                OneTimeWorkRequestBuilder<WorkoutSyncWorker>()
                    .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
                    .setInputData(workDataOf(WorkoutSyncWorker.ONCE to true))
                    .build()
            workManager.enqueueUniqueWork(WORKOUT_RETRY_WORK_NAME, ExistingWorkPolicy.KEEP, request)
        }

        /**
         * Returns true while a workout remains that WorkManager should retry later. One the server refused or could
         * not import stays queued with its GPX and the reason, and is only tried again on the next sync. It does not
         * keep the ones after it waiting.
         */
        suspend fun syncQueuedWorkouts(): Boolean = sending.withLock { sendQueuedWorkouts() }

        private suspend fun sendQueuedWorkouts(): Boolean {
            val account = accountOrNull() ?: return false
            val failed = mutableSetOf<String>()
            for (workout in activityDao.queuedWorkouts(account.key)) {
                if (!workout.uploadStarted) {
                    if (!File(workout.gpxPath).exists()) {
                        noteFailure(workout.localActivityId, FileNotFoundException("The recorded file is missing"))
                        failed += workout.localActivityId
                        continue
                    }
                    try {
                        apiFactory.createForLargeUploads(account.settings).uploadWorkout(workout)
                        activityDao.markUploadStarted(account.key, workout.localActivityId)
                        val _ = context.uploadFailures.edit { it.remove(failureKey(workout.localActivityId)) }
                    } catch (error: Exception) {
                        logFailure(TAG, "Could not upload a queued workout", error)
                        if (error.stopsEveryUpload()) return true
                        noteFailure(workout.localActivityId, error)
                        if (error.refusesFile()) failed += workout.localActivityId
                        continue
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
                        detail = toDetailEntity(detail, account.key),
                    )
                    File(workout.gpxPath).delete()
                    val _ =
                        context.uploadFailures.edit {
                            it.remove(failureKey(workout.localActivityId))
                            it.remove(failedSinceKey(workout.localActivityId))
                            it.remove(deletedKey(workout.localActivityId))
                        }
                } catch (error: Exception) {
                    logFailure(TAG, "Could not match an uploaded workout to its activity", error)
                    if (error.stopsEveryUpload()) return true
                    noteFailure(workout.localActivityId, error)
                    if (error.refusesFile()) failed += workout.localActivityId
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

        private suspend fun noteFailure(
            localActivityId: String,
            error: Exception,
        ) {
            val _ = context.uploadFailures.edit { it[failureKey(localActivityId)] = error.failureReason() }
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

        private suspend fun toDetailEntity(
            detail: ActivityDetail,
            accountKey: String,
        ) = withContext(Dispatchers.Default) {
            ActivityDetailEntity(
                accountKey = accountKey,
                id = detail.id,
                payload = json.encodeToString(ActivityDetail.serializer(), detail),
                cachedAt = System.currentTimeMillis(),
            )
        }

        private suspend fun toEntity(
            activity: Activity,
            accountKey: String,
            isLocal: Boolean = false,
        ) = withContext(Dispatchers.Default) {
            // The server's search reads the tags too, and what it finds must show up in the feed.
            val searchable = listOf(activity.name, activity.description, activity.sport) + activity.tags
            ActivityEntity(
                accountKey = accountKey,
                id = activity.id,
                startedAt = activity.startedAt,
                searchableText = searchable.filterNotNull().joinToString(" ").lowercase(),
                payload = json.encodeToString(Activity.serializer(), activity),
                isLocal = isLocal,
            )
        }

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

        private suspend fun decodeActivity(payload: String): Activity? =
            runCatching {
                withContext(Dispatchers.Default) { json.decodeFromString(Activity.serializer(), payload) }
            }.logFailure(TAG, "Could not decode a cached activity").getOrNull()

        private suspend fun decodeDetail(payload: String): ActivityDetail? =
            runCatching {
                withContext(Dispatchers.Default) { json.decodeFromString(ActivityDetail.serializer(), payload) }
            }.logFailure(TAG, "Could not decode a cached activity detail").getOrNull()
    }

/** A like the server answered or is about to, or with [liked] null only the new count, from a live event. */
private data class LikeChange(
    val accountKey: String,
    val id: String,
    val liked: Boolean?,
    val likeCount: Int,
) {
    fun applyTo(activity: Activity) = activity.copy(viewerLiked = liked ?: activity.viewerLiked, likeCount = likeCount)

    fun applyTo(detail: ActivityDetail) = detail.copy(viewerLiked = liked ?: detail.viewerLiked, likeCount = likeCount)
}

private fun List<LikeChange>.of(
    accountKey: String,
    id: String,
) = find { it.accountKey == accountKey && it.id == id }

private data class AccountScope(
    val key: String,
    val settings: AppSettings,
)

private const val WORKOUT_SYNC_WORK_NAME = "queued-workout-sync"
private const val WORKOUT_RETRY_WORK_NAME = "queued-workout-retry"

/** How long the server may still be trying to import a file by itself. */
private const val SERVER_RETRIES_MS = 60_000L

private const val TAG = "KondisActivities"
