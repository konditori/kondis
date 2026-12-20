package app.kondis.video

import java.util.Locale

/**
 * A video's length as players show it: `m:ss`, or `h:mm:ss` from an hour, in whole seconds. A clip shorter than a
 * second still reads `0:01`, so no video looks empty.
 */
fun formatVideoDuration(durationMs: Long): String {
    val rounded = (durationMs.coerceAtLeast(0) + MILLIS_PER_SECOND / 2) / MILLIS_PER_SECOND
    val seconds = if (durationMs > 0) rounded.coerceAtLeast(1) else 0
    val hours = seconds / 3600
    val minutes = seconds % 3600 / 60
    val rest = seconds % 60
    return if (hours > 0) {
        String.format(Locale.ROOT, "%d:%02d:%02d", hours, minutes, rest)
    } else {
        String.format(Locale.ROOT, "%d:%02d", minutes, rest)
    }
}

/**
 * The file name the server is told: the picked [name] when it has a video extension the server takes, else the
 * name with the extension of its [mimeType], since the server checks the extension. Null when neither says.
 */
fun videoFilename(
    name: String,
    mimeType: String?,
): String? {
    val trimmed = name.trim().ifEmpty { "video" }
    val extension = trimmed.substringAfterLast('.', "").lowercase(Locale.ROOT)
    if (extension in VIDEO_EXTENSIONS) return trimmed
    val fromType = mimeType?.lowercase(Locale.ROOT)?.let(MIME_EXTENSIONS::get) ?: return null
    val stem = if (extension.isEmpty()) trimmed else trimmed.substringBeforeLast('.')
    return "$stem.$fromType"
}

/** Whether a picked item of [mimeType] is a video, as opposed to a photo. */
fun isVideoType(mimeType: String?): Boolean = mimeType?.lowercase(Locale.ROOT)?.startsWith("video/") == true

/**
 * The server's reason a video failed, when it is short, one line and reads like a sentence for its owner; null
 * for tool output such as an encoder log, which only an administrator can use.
 */
fun displayableVideoError(error: String?): String? {
    val text = error?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    if (text.length > MAX_SHOWN_ERROR_LENGTH || '\n' in text) return null
    if (TECHNICAL_MARKERS.any { text.contains(it, ignoreCase = true) }) return null
    return text
}

private const val MILLIS_PER_SECOND = 1000L
private const val MAX_SHOWN_ERROR_LENGTH = 120

/** What the server takes; see `capabilities.uploads.videoExtensions`. */
private val VIDEO_EXTENSIONS = setOf("mp4", "mov", "avi", "m4v", "webm")

private val MIME_EXTENSIONS =
    mapOf(
        "video/mp4" to "mp4",
        "video/quicktime" to "mov",
        "video/x-msvideo" to "avi",
        "video/avi" to "avi",
        "video/x-m4v" to "m4v",
        "video/webm" to "webm",
    )

private val TECHNICAL_MARKERS = listOf("exception", "ffmpeg", "ffprobe", "stack", " at ", "errno", "exit code", "{")
