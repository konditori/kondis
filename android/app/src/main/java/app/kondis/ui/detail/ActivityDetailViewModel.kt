package app.kondis.ui.detail

import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.ActivityRepository
import app.kondis.data.ActivityVideoSource
import app.kondis.data.FailedPhotos
import app.kondis.data.PickedPhoto
import app.kondis.data.cloudflareRay
import app.kondis.data.failureReason
import app.kondis.data.isFirewallBlock
import app.kondis.data.logFailure
import app.kondis.data.remote.ActivityEventClient
import app.kondis.model.Activity
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityImage
import app.kondis.model.ActivityUpdate
import app.kondis.model.Comment
import app.kondis.model.CommentPage
import app.kondis.model.PhotoChanges
import app.kondis.model.Track
import app.kondis.strength.StrengthRepository
import app.kondis.strength.StrengthViewBlock
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.toActionError
import app.kondis.video.ActivityVideoUploads
import app.kondis.video.VideoUpload
import app.kondis.video.isVideoType
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import retrofit2.HttpException
import javax.inject.Inject
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource

data class DetailUiState(
    val activity: ActivityDetail? = null,
    /** The feed's copy, to show while [activity] is on the way. Nothing is edited or kept from it. */
    val feedCopy: Activity? = null,
    val loading: Boolean = false,
    val errorMessage: ActionError? = null,
    val saving: Boolean = false,
    val deleting: Boolean = false,
    /** How many edits were saved, so that the editor closes after a save and not after a failure. */
    val saves: Int = 0,
    /** Why the last save, like or delete did not happen. */
    val mutationError: ActionError? = null,
    val deleted: Boolean = false,
    val comments: List<Comment> = emptyList(),
    /** Where the next page of [comments] begins; null when they are all here. */
    val commentsCursor: String? = null,
    val commentsLoading: Boolean = false,
    val loadingMoreComments: Boolean = false,
    val moreCommentsFailed: Boolean = false,
    val commenting: Boolean = false,
    /** How many comments were posted, so that a draft is only cleared once it is. */
    val commentsPosted: Int = 0,
    /** The comment posted last, to scroll to once it is among [comments]. */
    val postedCommentId: String? = null,
    val commentError: ActionError? = null,
    /** The finished workout's logged sets, null until they load. */
    val strengthBlocks: List<StrengthViewBlock>? = null,
    val strengthBlocksFailed: Boolean = false,
    val uploadingPhotos: Boolean = false,
    /** Photos the server has taken but not yet made ready to show. */
    val processingPhotoIds: Set<String> = emptySet(),
    val photoError: PhotoError? = null,
    /** The photos of the last upload that are not on the activity. */
    val failedPhotos: FailedPhotos? = null,
    /** The signed-in athlete's id; only they change an activity's photos. */
    val ownId: String? = null,
    /** Whether the server takes videos, so the picker offers them; false until it says. */
    val videosEnabled: Boolean = false,
    /** This activity's videos on their way, and those that failed. */
    val videoUploads: List<VideoUpload> = emptyList(),
) {
    /** Whether the signed-in athlete owns the activity. An activity that names no owner is taken as theirs. */
    val isOwner: Boolean
        get() {
            val activity = activity ?: return false
            if (activity.id.startsWith(LOCAL_ACTIVITY_ID_PREFIX)) return false
            val owner = activity.userId ?: activity.athlete?.id ?: return true
            return owner == ownId
        }
}

/** Why photos did not reach the activity. */
sealed interface PhotoError {
    /** The upload failed; [reason] is short and untranslated, to show under the message. */
    data class UploadFailed(
        val reason: String,
    ) : PhotoError

    /** A firewall in front of the server, such as Cloudflare's WAF, refused a photo; [ray] finds it in its log. */
    data class Blocked(
        val ray: String?,
    ) : PhotoError

    /** The server took the photos but did not make them ready in time. */
    data object NotProcessed : PhotoError

    /** A photo could not be deleted; [reason] is short and untranslated. */
    data class DeleteFailed(
        val reason: String,
    ) : PhotoError
}

/** The [PhotoError] for a failed upload. */
internal fun Throwable.photoError(): PhotoError =
    if (this is HttpException && isFirewallBlock()) {
        PhotoError.Blocked(cloudflareRay())
    } else {
        PhotoError.UploadFailed(failureReason())
    }

@HiltViewModel
class ActivityDetailViewModel
    @Inject
    constructor(
        private val repository: ActivityRepository,
        private val eventClient: ActivityEventClient,
        private val strength: StrengthRepository,
        private val videoUploads: ActivityVideoUploads,
    ) : ViewModel() {
        /** The photos on their way, also those of an activity that is no longer shown. */
        private val photoUploads =
            CoroutineScope(viewModelScope.coroutineContext + SupervisorJob(viewModelScope.coroutineContext[Job]))
        private val mutableState = MutableStateFlow(DetailUiState())
        val state: StateFlow<DetailUiState> = mutableState.asStateFlow()
        private var activityId: String? = null
        private var observeJob: Job? = null
        private var feedCopyJob: Job? = null

        /** Loads the comments again, or their next page. */
        private var commentsJob: Job? = null

        /** Whether the server said the activity is gone, or not the viewer's to see. */
        private var refused = false
        private var eventJob: Job? = null
        private var strengthWorkoutId: String? = null

        init {
            // The photos belong to the account that chose them.
            viewModelScope.launch {
                repository.accounts().drop(1).collect {
                    photoUploads.coroutineContext.cancelChildren()
                    forgetPhotos()
                }
            }
            viewModelScope.launch {
                videoUploads.uploads.collect { uploads ->
                    mutableState.value =
                        mutableState.value.copy(videoUploads = uploads.filter { it.activityId == activityId })
                }
            }
            // Whose comments someone sees depends on who they are. The next account's own come with its connection.
            viewModelScope.launch { repository.accounts().drop(1).collect { forgetComments() } }
        }

        fun load(id: String) {
            if (id == activityId) return
            activityId = id
            forgetPhotos()
            observeJob?.cancel()
            hideFeedCopy()
            refused = false
            eventJob?.cancel()
            forgetComments()
            mutableState.value =
                mutableState.value.copy(
                    activity = null,
                    loading = true,
                    errorMessage = null,
                    saving = false,
                    deleting = false,
                    deleted = false,
                    mutationError = null,
                    commenting = false,
                    strengthBlocks = null,
                    strengthBlocksFailed = false,
                )
            strengthWorkoutId = null
            mutableState.value =
                mutableState.value.copy(videoUploads = videoUploads.uploads.value.filter { it.activityId == id })
            viewModelScope.launch {
                val ownId = runCatching { repository.ownId() }.getOrNull()
                mutableState.value = mutableState.value.copy(ownId = ownId)
            }
            viewModelScope.launch {
                val videos = repository.videoCapabilities()
                mutableState.value = mutableState.value.copy(videosEnabled = videos?.enabled == true)
            }
            observeJob =
                viewModelScope.launch {
                    repository.detail(id).collect { activity ->
                        if (activity != null) {
                            hideFeedCopy()
                        } else if (mutableState.value.activity == null) {
                            showFeedCopy(id)
                        }
                        mutableState.value =
                            mutableState.value.copy(
                                activity = activity,
                                // Without a cached copy it goes on until the server has answered, or for a workout
                                // that is only on this phone, ends here.
                                loading =
                                    activity == null && mutableState.value.loading &&
                                        !id.startsWith(LOCAL_ACTIVITY_ID_PREFIX),
                            )
                        activity?.strength?.workoutId?.let(::loadStrengthBlocks)
                        if (activity != null && activity.id != id) switchToRemoteActivity(activity.id)
                    }
                }
            refresh()
            loadComments(id)
            if (!id.startsWith(LOCAL_ACTIVITY_ID_PREFIX)) eventJob = viewModelScope.launch { followEvents(id) }
        }

        /** Shows the feed's copy of an activity that was not opened before, until its detail is there. */
        private fun showFeedCopy(id: String) {
            if (refused || feedCopyJob != null || id.startsWith(LOCAL_ACTIVITY_ID_PREFIX)) return
            feedCopyJob =
                viewModelScope.launch {
                    repository.feedCopy(id).collect { mutableState.value = mutableState.value.copy(feedCopy = it) }
                }
        }

        private fun hideFeedCopy() {
            feedCopyJob?.cancel()
            feedCopyJob = null
            mutableState.value = mutableState.value.copy(feedCopy = null)
        }

        private fun hideFeedCopyIfRefused(error: Throwable) {
            if (error !is HttpException || error.code() !in 400..499) return
            refused = true
            hideFeedCopy()
        }

        /**
         * Reloads the activity after its live events, but only while a screen shows it: this view model outlives the
         * screen. Events that come while it is hidden, or during a reload, share one reload afterwards.
         */
        private suspend fun followEvents(id: String) =
            coroutineScope {
                val opened = TimeSource.Monotonic.markNow()
                val changes = Channel<Unit>(Channel.CONFLATED)
                var commentsChanged = false
                launch {
                    for (change in changes) {
                        mutableState.subscriptionCount.first { it > 0 }
                        // This reload also covers what came while it waited for the screen.
                        changes.tryReceive()
                        val withComments = commentsChanged
                        commentsChanged = false
                        runCatching { repository.refreshDetail(id) }
                            .logFailure(TAG, "Could not refresh the activity")
                            .onFailure(::hideFeedCopyIfRefused)
                            .onSuccess { mutableState.value = mutableState.value.copy(errorMessage = null) }
                        if (withComments) loadComments(id)
                    }
                }
                eventClient.observe(id).collect { event ->
                    // Nothing to catch up on when the connection was there, or came, as the activity loaded.
                    val connected = event.type == "connected"
                    if (connected && opened.elapsedNow() < JUST_LOADED && state.value.errorMessage == null) {
                        return@collect
                    }
                    if (event.likeCount != null) {
                        // Also while hidden: it takes no request, and the feed shows the count too.
                        runCatching { repository.applyLikeCount(id, event.likeCount) }
                            .logFailure(TAG, "Could not store the like count")
                        return@collect
                    }
                    if (connected || event.type.startsWith("activity.comment.")) commentsChanged = true
                    changes.trySend(Unit)
                }
            }

        private fun switchToRemoteActivity(remoteId: String) {
            if (remoteId == activityId) return
            activityId = remoteId
            observeJob?.cancel()
            eventJob?.cancel()
            observeJob =
                viewModelScope.launch {
                    // The local activity stays until the server's is there. That one goes with its account.
                    var arrived = false
                    repository.detail(remoteId).collect { activity ->
                        if (activity != null) arrived = true
                        mutableState.value =
                            mutableState.value.copy(
                                activity = if (arrived) activity else mutableState.value.activity,
                                loading = false,
                            )
                        activity?.strength?.workoutId?.let(::loadStrengthBlocks)
                    }
                }
            refresh()
            loadComments(remoteId)
            eventJob = viewModelScope.launch { followEvents(remoteId) }
        }

        /** Every set of the workout behind a strength activity, once per workout. */
        private fun loadStrengthBlocks(workoutId: String) {
            if (workoutId == strengthWorkoutId) return
            strengthWorkoutId = workoutId
            viewModelScope.launch {
                val result =
                    runCatching { strength.liveWorkout(workoutId).blocks }
                        .logFailure(TAG, "Could not load the workout's sets")
                // The screen may show another activity by now.
                if (workoutId != strengthWorkoutId) return@launch
                result
                    .onSuccess { blocks ->
                        mutableState.value =
                            mutableState.value.copy(strengthBlocks = blocks, strengthBlocksFailed = false)
                    }.onFailure {
                        strengthWorkoutId = null
                        mutableState.value = mutableState.value.copy(strengthBlocksFailed = true)
                    }
            }
        }

        fun refresh() {
            val id = activityId ?: return
            if (id.startsWith(LOCAL_ACTIVITY_ID_PREFIX)) return
            viewModelScope.launch {
                mutableState.value = mutableState.value.copy(loading = true, errorMessage = null)
                val result =
                    runCatching { repository.refreshDetail(id) }.logFailure(TAG, "Could not refresh the activity")
                // The screen may show another activity by now.
                if (id != activityId) return@launch
                result.onFailure { error ->
                    hideFeedCopyIfRefused(error)
                    mutableState.value = mutableState.value.copy(errorMessage = error.toActionError())
                }
                mutableState.value = mutableState.value.copy(loading = false)
            }
        }

        /** The activity's track with every recorded point, or null when there is no getting it now. */
        suspend fun recordedTrack(): Track? {
            val id = activityId?.takeUnless { it.startsWith(LOCAL_ACTIVITY_ID_PREFIX) } ?: return null
            return runCatching { repository.recordedTrack(id) }
                .logFailure(TAG, "Could not load the recorded track")
                .getOrNull()
        }

        fun refreshDiscussion() {
            val id = activityId ?: return
            refresh()
            loadComments(id)
        }

        /** Changes what shows for the activity [id], unless another one was opened since. */
        private fun show(
            id: String,
            change: (DetailUiState) -> DetailUiState,
        ) {
            if (id == activityId) mutableState.value = change(mutableState.value)
        }

        /** Saves the editor: the activity's fields, then the photos the athlete removed or moved. */
        fun update(
            update: ActivityUpdate,
            photos: PhotoChanges = PhotoChanges(),
        ) {
            val id = activityId ?: return
            if (id.startsWith(LOCAL_ACTIVITY_ID_PREFIX)) return
            viewModelScope.launch {
                mutableState.value = mutableState.value.copy(saving = true, mutationError = null)
                runCatching {
                    repository.updateActivity(id, update)
                    if (!photos.isEmpty) repository.applyPhotoChanges(id, photos)
                }.logFailure(TAG, "Could not update the activity")
                    .onSuccess {
                        // The editor of another activity opened since must not close.
                        show(id) { it.copy(saves = it.saves + 1) }
                    }.onFailure { error ->
                        show(id) { it.copy(mutationError = error.toActionError("could_not_save_activity")) }
                    }
                show(id) { it.copy(saving = false) }
            }
        }

        fun setLiked(liked: Boolean) {
            val id = activityId ?: return
            if (id.startsWith(LOCAL_ACTIVITY_ID_PREFIX)) return
            viewModelScope.launch {
                mutableState.value = mutableState.value.copy(mutationError = null)
                runCatching { repository.setLiked(id, liked) }
                    .logFailure(TAG, "Could not change the like")
                    .onFailure { error ->
                        show(id) { it.copy(mutationError = error.toActionError("could_not_update_like")) }
                    }
            }
        }

        private fun forgetComments() {
            commentsJob?.cancel()
            mutableState.value =
                mutableState.value.copy(
                    comments = emptyList(),
                    commentsCursor = null,
                    commentsLoading = false,
                    loadingMoreComments = false,
                    moreCommentsFailed = false,
                    postedCommentId = null,
                    commentError = null,
                )
        }

        /** Loads the comments from their start, as far as they are here already. */
        private fun loadComments(id: String) {
            if (id.startsWith(LOCAL_ACTIVITY_ID_PREFIX)) return
            // A page still on its way belongs to the comments this replaces.
            commentsJob?.cancel()
            commentsJob =
                viewModelScope.launch {
                    mutableState.value = mutableState.value.copy(commentsLoading = true, loadingMoreComments = false)
                    val result = runCatching { loadedComments(id) }.logFailure(TAG, "Could not load comments")
                    val current = mutableState.value
                    val page = result.getOrDefault(CommentPage(current.comments, current.commentsCursor))
                    mutableState.value =
                        current.copy(
                            comments = page.comments,
                            commentsCursor = page.nextCursor,
                            commentsLoading = false,
                            moreCommentsFailed = current.moreCommentsFailed && result.isFailure,
                            commentError = result.exceptionOrNull()?.toActionError("could_not_load_comments"),
                        )
                }
        }

        /**
         * As many comments as are here, so that the reader keeps their place; all of them when all are here, so that
         * a new one shows; and at least as far as the one just posted. Nothing is here yet when an activity opens.
         */
        private suspend fun loadedComments(id: String): CommentPage {
            val before = mutableState.value
            val hadAll = before.comments.isNotEmpty() && before.commentsCursor == null
            var page = repository.comments(id)
            while (hadAll || page.comments.size < before.comments.size || isPostedAfter(page)) {
                page = page.followedBy(repository.comments(id, page.nextCursor ?: break))
            }
            return page
        }

        private fun isPostedAfter(page: CommentPage): Boolean {
            val posted = mutableState.value.postedCommentId ?: return false
            return page.comments.none { it.id == posted }
        }

        fun loadMoreComments() {
            val id = activityId ?: return
            val current = mutableState.value
            val cursor = current.commentsCursor ?: return
            if (current.commentsLoading || current.loadingMoreComments) return
            commentsJob =
                viewModelScope.launch {
                    mutableState.value =
                        mutableState.value.copy(loadingMoreComments = true, moreCommentsFailed = false)
                    runCatching { repository.comments(id, cursor) }
                        .logFailure(TAG, "Could not load more comments")
                        .onSuccess { next ->
                            val page = CommentPage(mutableState.value.comments, cursor).followedBy(next)
                            // In one step: the screen asks for the next page as soon as it sees the new cursor.
                            mutableState.value =
                                mutableState.value.copy(
                                    comments = page.comments,
                                    commentsCursor = page.nextCursor,
                                    loadingMoreComments = false,
                                )
                        }.onFailure {
                            mutableState.value =
                                mutableState.value.copy(loadingMoreComments = false, moreCommentsFailed = true)
                        }
                }
        }

        fun addComment(body: String) {
            val id = activityId ?: return
            val trimmed = body.trim()
            if (id.startsWith(LOCAL_ACTIVITY_ID_PREFIX) || trimmed.isEmpty()) return
            viewModelScope.launch {
                mutableState.value = mutableState.value.copy(commenting = true, commentError = null)
                val result =
                    runCatching { repository.addComment(id, trimmed) }.logFailure(TAG, "Could not add the comment")
                if (id != activityId) return@launch
                result
                    .onSuccess { comment ->
                        mutableState.value =
                            mutableState.value.copy(
                                commentsPosted = mutableState.value.commentsPosted + 1,
                                postedCommentId = comment.id,
                            )
                        showComment(id, comment)
                    }.onFailure { error ->
                        mutableState.value =
                            mutableState.value.copy(commentError = error.toActionError("could_not_post_comment"))
                    }
                mutableState.value = mutableState.value.copy(commenting = false)
            }
        }

        /** Shows a comment just posted, unless its live event already brought it. */
        private fun showComment(
            id: String,
            comment: Comment,
        ) {
            val shown = mutableState.value.comments
            if (shown.any { it.id == comment.id }) return
            // It comes after those that are not here yet.
            if (mutableState.value.commentsCursor != null) return loadComments(id)
            mutableState.value = mutableState.value.copy(comments = shown + comment)
        }

        fun delete() {
            val id = activityId ?: return
            if (id.startsWith(LOCAL_ACTIVITY_ID_PREFIX)) return
            viewModelScope.launch {
                mutableState.value = mutableState.value.copy(deleting = true, mutationError = null)
                runCatching { repository.deleteActivity(id) }
                    .logFailure(TAG, "Could not delete the activity")
                    // Another activity opened since must not close.
                    .onSuccess { show(id) { it.copy(deleted = true) } }
                    .onFailure { error -> show(id) { it.copy(mutationError = error.toActionError(DELETE_FAILED)) } }

                show(id) { it.copy(deleting = false) }
            }
        }

        /** Deletes one photo, as the photo viewer asks. */
        fun deletePhoto(imageId: String) {
            val id = activityId ?: return
            if (id.startsWith(LOCAL_ACTIVITY_ID_PREFIX)) return
            viewModelScope.launch {
                mutableState.value = mutableState.value.copy(photoError = null)
                runCatching { repository.applyPhotoChanges(id, PhotoChanges(remove = listOf(imageId))) }
                    .logFailure(TAG, "Could not delete the photo")
                    .onFailure { error ->
                        show(id) { it.copy(photoError = PhotoError.DeleteFailed(error.failureReason())) }
                    }
            }
        }

        /** Sends what the athlete picked: photos through the photo upload, videos through the chunked one. */
        fun uploadMedia(uris: List<Uri>) {
            val id = activityId ?: return
            if (id.startsWith(LOCAL_ACTIVITY_ID_PREFIX) || uris.isEmpty()) return
            viewModelScope.launch {
                val (videos, images) =
                    withContext(Dispatchers.IO) { uris.partition { isVideoType(repository.mediaType(it)) } }
                if (videos.isNotEmpty()) videoUploads.start(id, videos)
                uploadImages(images)
            }
        }

        /** Cancels a video upload, or clears one that failed; either way the server forgets the video. */
        fun removeVideoUpload(key: String) = videoUploads.remove(key)

        fun uploadImages(uris: List<Uri>) =
            sendPhotos(uris.mapIndexed { index, uri -> PickedPhoto(index + 1, uri) }, FailedPhotos())

        /** Sends the photos again that did not arrive. */
        fun retryPhotos() {
            val failed = mutableState.value.failedPhotos ?: return
            if (failed.canRetry) sendPhotos(failed.unsent, failed)
        }

        /** Sends the photos. [before] holds those an earlier try failed on for good; the message keeps naming them. */
        private fun sendPhotos(
            photos: List<PickedPhoto>,
            before: FailedPhotos,
        ) {
            val id = activityId ?: return
            if (id.startsWith(LOCAL_ACTIVITY_ID_PREFIX) || photos.isEmpty()) return
            mutableState.value =
                mutableState.value.copy(uploadingPhotos = true, photoError = null, failedPhotos = null)
            photoUploads.launch {
                val result =
                    runCatching { sendPhotosTo(id, photos, before) }
                        .logFailure(TAG, "Could not upload images")
                if (id != activityId) return@launch
                val uploaded = result.getOrNull().orEmpty().map { it.id }
                show(id) {
                    it.copy(
                        uploadingPhotos = false,
                        processingPhotoIds = it.processingPhotoIds + uploaded,
                        photoError = result.exceptionOrNull()?.photoError(),
                    )
                }
                awaitPhotos(id)
            }
        }

        /** Uploads the photos, shows which ones are missing, and returns the others. */
        private suspend fun sendPhotosTo(
            id: String,
            photos: List<PickedPhoto>,
            before: FailedPhotos,
        ): List<ActivityImage> {
            val (uploaded, failed) = repository.uploadImages(id, photos)
            val missing =
                failed.copy(
                    tooLarge = before.tooLarge + failed.tooLarge,
                    refused = before.refused + failed.refused,
                    cause = failed.cause ?: before.cause.takeIf { before.refused.isNotEmpty() },
                    blocked = failed.blocked ?: before.blocked,
                )
            if (id == activityId && !missing.isEmpty()) {
                mutableState.value = mutableState.value.copy(failedPhotos = missing)
            }
            return uploaded
        }

        private fun forgetPhotos() {
            mutableState.value =
                mutableState.value.copy(
                    uploadingPhotos = false,
                    processingPhotoIds = emptySet(),
                    photoError = null,
                    failedPhotos = null,
                )
        }

        /**
         * Refreshes the activity every two seconds, for up to two minutes, until the uploaded photos are ready.
         * The server's activity event usually shows them first.
         */
        private suspend fun awaitPhotos(id: String) {
            repeat(PHOTO_POLL_ATTEMPTS) {
                if (id != activityId) return
                val ready =
                    mutableState.value.activity
                        ?.images
                        .orEmpty()
                        .map { it.id }
                        .toSet()
                val waiting = mutableState.value.processingPhotoIds - ready
                mutableState.value = mutableState.value.copy(processingPhotoIds = waiting)
                if (waiting.isEmpty()) return
                delay(PHOTO_POLL_INTERVAL_MS)
                runCatching { repository.refreshDetail(id) }.logFailure(TAG, "Could not refresh the activity")
            }
            if (id == activityId && mutableState.value.processingPhotoIds.isNotEmpty()) {
                mutableState.value =
                    mutableState.value.copy(processingPhotoIds = emptySet(), photoError = PhotoError.NotProcessed)
            }
        }

        suspend fun loadImage(
            path: String,
            size: IntSize?,
        ): Bitmap? = repository.loadActivityImage(path, size)

        suspend fun videoSource(path: String): ActivityVideoSource? = repository.activityVideoSource(path)
    }

/**
 * This page with the [next] one behind it. The server begins at the first comment again when the one the next page
 * should follow has been deleted, so what is here already is left out.
 */
private fun CommentPage.followedBy(next: CommentPage): CommentPage {
    val known = comments.mapTo(HashSet()) { it.id }
    return next.copy(comments = comments + next.comments.filter { it.id !in known })
}

internal const val DELETE_FAILED = "could_not_delete_activity"
private const val LOCAL_ACTIVITY_ID_PREFIX = "local-"
private const val PHOTO_POLL_ATTEMPTS = 60
private const val PHOTO_POLL_INTERVAL_MS = 2_000L

/** How long after opening an activity what it loaded still counts as current. */
private val JUST_LOADED = 2.seconds

private const val TAG = "KondisActivity"
