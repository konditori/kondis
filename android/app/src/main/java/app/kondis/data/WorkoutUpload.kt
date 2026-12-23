package app.kondis.data

import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.data.remote.ActivityUpload
import app.kondis.data.remote.KondisApi
import kotlinx.coroutines.delay
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.asRequestBody
import retrofit2.HttpException
import java.io.File
import java.time.Duration
import java.time.Instant

/** What became of a workout sent to the server. */
internal sealed interface UploadOutcome {
    data class Stored(
        val activityId: String,
    ) : UploadOutcome

    data class Failed(
        val reason: String,
    ) : UploadOutcome

    /** The server made an activity of it, which somebody deleted there. */
    data object Deleted : UploadOutcome

    data object Waiting : UploadOutcome
}

/** Sends the workout under its local id, so the server stores it once even if the app has to send it again. */
internal suspend fun KondisApi.uploadWorkout(workout: QueuedWorkoutEntity) {
    val file = File(workout.gpxPath)
    uploadActivity(
        MultipartBody.Part.createFormData("externalId", workout.localActivityId),
        MultipartBody.Part.createFormData("file", file.name, file.asRequestBody("application/gpx+xml".toMediaType())),
    )
}

/** Asks for a sent workout, less and less often, until the server has read it or 20 seconds have passed. */
internal suspend fun KondisApi.awaitWorkout(workout: QueuedWorkoutEntity): UploadOutcome {
    for (wait in POLL_DELAYS_MS) {
        val outcome = workoutOutcome(workout)
        if (outcome != UploadOutcome.Waiting) return outcome
        delay(wait)
    }
    return workoutOutcome(workout)
}

private suspend fun KondisApi.workoutOutcome(workout: QueuedWorkoutEntity): UploadOutcome {
    val uploads =
        try {
            uploads(workout.localActivityId).uploads
        } catch (error: HttpException) {
            // A server from before uploads could be looked up.
            if (error.code() != 404) throw error
            return matchByStart(workout)
        }
    val upload = uploads.firstOrNull()
    if (upload == null) {
        // Sent by an app version that gave no id. The server knows the file again and answers with its activity.
        if (!File(workout.gpxPath).exists()) return matchByStart(workout)
        uploadWorkout(workout)
        return UploadOutcome.Waiting
    }
    return when (upload.status) {
        ActivityUpload.PARSED, ActivityUpload.DUPLICATE -> {
            upload.activityId?.let(UploadOutcome::Stored) ?: UploadOutcome.Deleted
        }

        ActivityUpload.FAILED -> {
            UploadOutcome.Failed(upload.error.orEmpty())
        }

        else -> {
            UploadOutcome.Waiting
        }
    }
}

/** The uploaded activity that starts when the workout did and has its title or none. */
private suspend fun KondisApi.matchByStart(workout: QueuedWorkoutEntity): UploadOutcome {
    val expected = runCatching { Instant.parse(workout.startedAt) }.getOrNull() ?: return UploadOutcome.Waiting
    return activities(limit = 50)
        .activities
        .filter { it.name == workout.title || it.name == null }
        .mapNotNull { activity ->
            val start = runCatching { Instant.parse(activity.startedAt) }.getOrNull() ?: return@mapNotNull null
            activity.id to Duration.between(expected, start).abs()
        }.filter { (_, difference) -> difference.seconds <= 120 }
        .minByOrNull { (_, difference) -> difference }
        ?.let { (id) -> UploadOutcome.Stored(id) }
        ?: UploadOutcome.Waiting
}

private val POLL_DELAYS_MS = listOf(500L, 1_000L, 2_000L, 4_000L, 6_000L, 6_500L)
