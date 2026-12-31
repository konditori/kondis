package app.kondis.data

import android.net.Uri
import app.kondis.model.ActivityImage
import kotlinx.coroutines.delay
import kotlinx.serialization.SerializationException
import retrofit2.HttpException
import java.io.IOException
import java.io.InterruptedIOException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/** A photo to send. [number] is its place among the photos the athlete picked, from 1, and names it in a message. */
data class PickedPhoto(
    val number: Int,
    val uri: Uri,
)

/** The photos that are not on the activity after sending, by what the athlete can do about it. */
data class FailedPhotos(
    val tooLarge: List<PickedPhoto> = emptyList(),
    /** Refused by the server. Sending the same photo again does not help. */
    val refused: List<PickedPhoto> = emptyList(),
    /** Could not be read, or did not arrive because of the connection, the server or the session. */
    val unsent: List<PickedPhoto> = emptyList(),
    /** Whether sending the unsent ones again can help. Not when the session or the activity is gone. */
    val canRetry: Boolean = false,
    /** The last failure, unless it says enough that a photo is in [tooLarge] or [blocked]. */
    val cause: Throwable? = null,
    /** A firewall in front of the server refused one of [refused], and answered this. */
    val blocked: HttpException? = null,
) {
    fun isEmpty() = tooLarge.isEmpty() && refused.isEmpty() && unsent.isEmpty()
}

/** The photos as the server took them, most still being processed, and the ones it does not have. */
data class SentPhotos(
    val uploaded: List<ActivityImage>,
    val failed: FailedPhotos,
)

/** The photo could not be read on this phone. */
class UnreadablePhotoException(
    cause: Throwable?,
) : Exception("The photo could not be read", cause)

/** The account that chose the photos is no longer signed in. */
class SignedOutException : Exception("Signed out")

/** Why a photo is not on the activity. */
private enum class Problem {
    /** The connection broke, or the server took too long. */
    NoAnswer,

    /** The server answered that it cannot take the photo now. */
    ServerTrouble,

    /** The session or the activity is gone, so no other photo would arrive either. */
    Gone,
    Unreadable,
    TooLarge,
    Blocked,
    Refused,
}

private fun Throwable.problem(): Problem =
    when (this) {
        // Not from Kondis: a page from a network that wants a sign-in, for example.
        is IOException, is SerializationException -> {
            Problem.NoAnswer
        }

        is SignedOutException -> {
            Problem.Gone
        }

        is UnreadablePhotoException -> {
            Problem.Unreadable
        }

        is HttpException -> {
            when {
                code() == 408 || code() == 429 || code() >= 500 -> Problem.ServerTrouble
                code() == 413 -> Problem.TooLarge
                isFirewallBlock() -> Problem.Blocked
                code() in setOf(401, 403, 404) -> Problem.Gone
                else -> Problem.Refused
            }
        }

        else -> {
            Problem.Refused
        }
    }

/**
 * Sends the photos one after the other, which keeps their order. A photo the server refuses does not stop the ones
 * after it. One that does not arrive is sent again a few times: the server keeps a photo once, so a second copy adds
 * nothing. If there is still no answer, the ones after it would not arrive either, so it stops there. If the server
 * only answers with errors, one try of the next photo tells whether the trouble is the photo or the server.
 */
suspend fun sendPhotos(
    photos: List<PickedPhoto>,
    send: suspend (PickedPhoto) -> ActivityImage,
): SentPhotos {
    val uploaded = mutableListOf<ActivityImage>()
    var failed = FailedPhotos()
    // Whether a photo got only errors, and none has arrived since.
    var serverInDoubt = false
    for ((index, photo) in photos.withIndex()) {
        val error =
            runCatching { uploaded += sendWithRetries(photo, if (serverInDoubt) emptyList() else RETRY_AFTER, send) }
                .logFailure(TAG, "Could not upload photo ${photo.number}")
                .onSuccess { serverInDoubt = false }
                .exceptionOrNull() ?: continue
        val problem = error.problem()
        failed =
            when {
                problem == Problem.TooLarge -> {
                    failed.copy(tooLarge = failed.tooLarge + photo)
                }

                problem == Problem.Blocked -> {
                    failed.copy(refused = failed.refused + photo, blocked = error as HttpException)
                }

                problem == Problem.Refused -> {
                    failed.copy(refused = failed.refused + photo, cause = error)
                }

                problem == Problem.Unreadable || (problem == Problem.ServerTrouble && !serverInDoubt) -> {
                    failed.copy(unsent = failed.unsent + photo, canRetry = true, cause = error)
                }

                else -> {
                    val unsent = failed.unsent + photos.drop(index)
                    val stopped = failed.copy(unsent = unsent, canRetry = problem != Problem.Gone, cause = error)
                    return SentPhotos(uploaded, stopped)
                }
            }
        if (problem == Problem.ServerTrouble) serverInDoubt = true
    }
    return SentPhotos(uploaded, failed)
}

/** Sends a photo, again after each of the [pauses] while that can help. Ends at once when it is cancelled. */
private suspend fun sendWithRetries(
    photo: PickedPhoto,
    pauses: List<Duration>,
    send: suspend (PickedPhoto) -> ActivityImage,
): ActivityImage {
    for (pause in pauses) {
        runCatching { return send(photo) }
            .logFailure(TAG, "Could not upload photo ${photo.number} yet")
            .onFailure { if (!it.mayPass()) throw it }
        delay(pause)
    }
    return send(photo)
}

/** Whether another try can help. After a time-out it only makes the athlete wait: the server had two minutes. */
private fun Throwable.mayPass(): Boolean =
    this !is InterruptedIOException && problem() in setOf(Problem.NoAnswer, Problem.ServerTrouble)

/** How long to wait before each new try of a photo that did not arrive. */
private val RETRY_AFTER = listOf(1.seconds, 4.seconds, 10.seconds)

private const val TAG = "KondisPhotos"
