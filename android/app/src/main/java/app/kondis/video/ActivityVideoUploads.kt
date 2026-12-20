package app.kondis.video

import android.net.Uri
import android.os.SystemClock
import app.kondis.data.ActivityRepository
import app.kondis.data.failureReason
import app.kondis.data.logFailure
import app.kondis.data.remote.KondisApi
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.model.ActivityImage
import app.kondis.model.CreateActivityVideo
import app.kondis.takeout.ArchiveReadException
import app.kondis.takeout.TakeoutDocuments
import app.kondis.takeout.retryDelayMillis
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import retrofit2.HttpException
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton

enum class VideoUploadPhase {
    /** Bytes are going to the server. */
    Uploading,

    /** The server has the file and is converting it. */
    Processing,

    /** It did not make it; [VideoUpload.error] says why. */
    Failed,
}

/** Why a video did not reach the activity. */
sealed interface VideoUploadError {
    /** The file is larger than the server takes. */
    data class TooLarge(
        val maxBytes: Long,
    ) : VideoUploadError

    /** The server takes no videos. */
    data object NotSupported : VideoUploadError

    /** Sending failed; [reason] is short and untranslated. */
    data class UploadFailed(
        val reason: String?,
    ) : VideoUploadError

    /** The server could not convert the video; [reason] is the server's, when it is fit to show. */
    data class ProcessingFailed(
        val reason: String?,
    ) : VideoUploadError
}

/** A video the athlete picked for an activity, from the first byte until it is ready to play. */
data class VideoUpload(
    /** Stays the same from the pick on; the server's id comes later. */
    val key: String,
    val activityId: String,
    val videoId: String? = null,
    val phase: VideoUploadPhase = VideoUploadPhase.Uploading,
    /** How far the upload or the conversion has come, 0 to 1; null while the server does not say. */
    val fraction: Float? = 0f,
    val error: VideoUploadError? = null,
)

/**
 * Sends picked videos to their activities in chunks, then follows the server's conversion until each is ready.
 * One for the app's lifetime, like the takeout importer, so an upload carries on while the athlete leaves the
 * activity; it stops with the app. A video that becomes ready refreshes its activity, which then shows it.
 */
@Singleton
class ActivityVideoUploads
    @Inject
    constructor(
        private val settingsRepository: SettingsRepository,
        private val apiFactory: KondisApiFactory,
        private val documents: TakeoutDocuments,
        private val activities: ActivityRepository,
    ) {
        private val mutableUploads = MutableStateFlow<List<VideoUpload>>(emptyList())

        /** Every video on its way, oldest first, and those that failed until the athlete removes them. */
        val uploads: StateFlow<List<VideoUpload>> = mutableUploads.asStateFlow()

        private val jobs = ConcurrentHashMap<String, Job>()

        // The server's id of each upload, kept after its row is gone so that cancelling can still delete it.
        private val videoIds = ConcurrentHashMap<String, String>()

        private val scope =
            CoroutineScope(
                SupervisorJob() + Dispatchers.IO +
                    CoroutineExceptionHandler { _, error -> logFailure(TAG, "A video upload failed", error) },
            )

        /** Starts uploading each of [uris], all videos, to [activityId]. */
        fun start(
            activityId: String,
            uris: List<Uri>,
        ) {
            uris.forEach { uri ->
                val key = UUID.randomUUID().toString()
                mutableUploads.update { it + VideoUpload(key, activityId) }
                val job =
                    scope.launch(start = CoroutineStart.LAZY) {
                        try {
                            run(key, activityId, uri)
                        } catch (error: CancellationException) {
                            throw error
                        } catch (error: Exception) {
                            // Whatever went wrong, the tile must not stay "uploading" forever.
                            logFailure(TAG, "Could not upload a video", error)
                            fail(key, VideoUploadError.UploadFailed(error.failureReason()))
                        } finally {
                            jobs.remove(key)
                        }
                    }
                jobs[key] = job
                job.start()
            }
        }

        /**
         * Stops an upload, or clears one that failed, and deletes the video from the server, which drops any
         * chunks it holds.
         */
        fun remove(key: String) {
            val upload = mutableUploads.value.firstOrNull { it.key == key } ?: return
            mutableUploads.update { list -> list.filterNot { it.key == key } }
            scope.launch {
                jobs[key]?.cancelAndJoin()
                val videoId = videoIds.remove(key) ?: upload.videoId ?: return@launch
                runCatching {
                    apiFactory
                        .create(
                            settingsRepository.settings.first(),
                        ).deleteActivityImage(upload.activityId, videoId)
                }.logFailure(TAG, "Could not delete the cancelled video")
            }
        }

        private suspend fun run(
            key: String,
            activityId: String,
            uri: Uri,
        ) {
            val mediaType = activities.mediaType(uri)
            val document = documents.describe(uri) ?: throw IOException("Could not read the picked video")
            val capabilities = activities.videoCapabilities()
            if (capabilities != null && !capabilities.enabled) return fail(key, VideoUploadError.NotSupported)
            val maxBytes = capabilities?.maxBytes
            if (maxBytes != null && document.size > maxBytes) return fail(key, VideoUploadError.TooLarge(maxBytes))
            val filename =
                videoFilename(document.name, mediaType) ?: throw IOException("Not a video file: ${document.name}")

            val settings = settingsRepository.settings.first()
            val api = apiFactory.create(settings)
            val created =
                try {
                    api.createActivityVideo(activityId, CreateActivityVideo(filename = filename, size = document.size))
                } catch (error: HttpException) {
                    if (error.code() == 413) {
                        return fail(key, VideoUploadError.TooLarge(maxBytes ?: document.size))
                    }
                    throw error
                }
            val videoId = created.video.id
            videoIds[key] = videoId
            change(key) { it.copy(videoId = videoId) }

            val uploadApi = apiFactory.createForLargeUploads(settings)
            val size = document.size.coerceAtLeast(1)
            var lastPublished = 0L
            val sent =
                try {
                    sendVideoChunks(
                        initial = created,
                        send = { offset, length ->
                            val body =
                                documents.chunk(uri, offset, length) { bytes ->
                                    val now = SystemClock.elapsedRealtime()
                                    if (bytes == length || now - lastPublished >= PROGRESS_INTERVAL_MILLIS) {
                                        lastPublished = now
                                        val fraction = ((offset + bytes).toFloat() / size).coerceIn(0f, 1f)
                                        change(key) { it.copy(fraction = fraction) }
                                    }
                                }
                            uploadApi.uploadActivityVideoChunk(activityId, videoId, offset, body)
                        },
                        status = { api.activityVideo(activityId, videoId) },
                    )
                } catch (error: ArchiveReadException) {
                    logFailure(TAG, "Could not read the video being uploaded", error)
                    return fail(key, VideoUploadError.UploadFailed(error.failureReason()))
                }
            awaitProcessing(key, activityId, videoId, sent.video, api)
        }

        /** Asks after the conversion every few seconds until the video is ready or has failed. */
        private suspend fun awaitProcessing(
            key: String,
            activityId: String,
            videoId: String,
            initial: ActivityImage,
            api: KondisApi,
        ) {
            var video = initial
            var failures = 0
            val giveUpAt = SystemClock.elapsedRealtime() + PROCESSING_POLL_LIMIT_MILLIS
            while (true) {
                when (video.status) {
                    "ready" -> {
                        videoIds.remove(key)
                        runCatching { activities.refreshDetail(activityId) }
                            .logFailure(TAG, "Could not refresh the activity with its new video")
                        mutableUploads.update { list -> list.filterNot { it.key == key } }
                        return
                    }

                    "failed" -> {
                        return fail(key, VideoUploadError.ProcessingFailed(displayableVideoError(video.error)))
                    }

                    else -> {
                        // Pending, or processing without a figure yet, shows an indeterminate bar.
                        val fraction =
                            video.progress?.toFloat()?.coerceIn(0f, 1f)?.takeIf {
                                video.status ==
                                    "processing"
                            }
                        change(key) { it.copy(phase = VideoUploadPhase.Processing, fraction = fraction) }
                    }
                }
                // The server announces a ready video on the activity's event stream too; this is for the tile.
                if (SystemClock.elapsedRealtime() > giveUpAt) {
                    mutableUploads.update { list -> list.filterNot { it.key == key } }
                    return
                }
                delay(if (failures == 0) PROCESSING_POLL_MILLIS else retryDelayMillis(failures))
                video =
                    try {
                        api.activityVideo(activityId, videoId).video.also { failures = 0 }
                    } catch (error: HttpException) {
                        if (error.code() == 404) {
                            // Deleted elsewhere, with the activity say.
                            mutableUploads.update { list -> list.filterNot { it.key == key } }
                            return
                        }
                        failures++
                        logFailure(TAG, "Could not ask after a video's conversion", error)
                        video
                    } catch (error: IOException) {
                        failures++
                        logFailure(TAG, "Could not ask after a video's conversion", error)
                        video
                    }
            }
        }

        private fun fail(
            key: String,
            error: VideoUploadError,
        ) = change(key) { it.copy(phase = VideoUploadPhase.Failed, fraction = null, error = error) }

        private fun change(
            key: String,
            transform: (VideoUpload) -> VideoUpload,
        ) {
            mutableUploads.update { list -> list.map { if (it.key == key) transform(it) else it } }
        }

        private companion object {
            const val PROGRESS_INTERVAL_MILLIS = 250L
            const val PROCESSING_POLL_MILLIS = 3_000L
            const val PROCESSING_POLL_LIMIT_MILLIS = 2 * 60 * 60 * 1000L
        }
    }

private const val TAG = "KondisVideo"
