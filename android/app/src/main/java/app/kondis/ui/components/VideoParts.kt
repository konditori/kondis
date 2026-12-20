package app.kondis.ui.components

import android.provider.Settings
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.kondis.model.ActivityImage
import app.kondis.takeout.formatBytes
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import app.kondis.video.VideoUpload
import app.kondis.video.VideoUploadError
import app.kondis.video.VideoUploadPhase
import app.kondis.video.formatVideoDuration
import kotlin.math.roundToInt

/** The pill's black at 62%, the same over any frame in either theme. */
private val PillScrim = Color.Black.copy(alpha = 0.62f)

/**
 * What marks a tile as a video: a small play triangle and the length, white on a dark pill, in the tile's
 * bottom-left corner. [compact] is for small thumbnails. Read out as "Video, 1:23".
 */
@Composable
fun VideoDurationPill(
    durationMs: Long?,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
) {
    val duration = durationMs?.let(::formatVideoDuration)
    val label = duration?.let { tr("video_duration", it) } ?: tr("activity_video")
    Row(
        modifier =
            modifier
                .clip(CircleShape)
                .background(PillScrim)
                .padding(
                    start = if (compact) 4.dp else 5.dp,
                    end =
                        if (duration == null) {
                            4.dp
                        } else if (compact) {
                            6.dp
                        } else {
                            8.dp
                        },
                    top = 2.dp,
                    bottom = 2.dp,
                ).clearAndSetSemantics { contentDescription = label }
                .testTag("video-duration-pill"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(if (compact) 1.dp else 2.dp),
    ) {
        Icon(
            Icons.Rounded.PlayArrow,
            contentDescription = null,
            tint = Color.White,
            modifier = Modifier.size(if (compact) 14.dp else 16.dp),
        )
        duration?.let {
            Text(
                it,
                color = Color.White,
                style =
                    TextStyle(
                        fontFamily = MaterialTheme.typography.labelSmall.fontFamily,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = if (compact) 11.sp else 12.sp,
                        lineHeight = 16.sp,
                        fontFeatureSettings = "tnum",
                    ),
            )
        }
    }
}

/** The pill in a video tile's corner, inset 8dp, or 6dp on a small thumbnail; nothing for a photo. */
@Composable
fun VideoPillOverlay(
    image: ActivityImage,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
) {
    if (!image.isVideo) return
    VideoDurationPill(
        durationMs = image.durationMs,
        modifier = modifier.padding(if (compact) 6.dp else 8.dp),
        compact = compact,
    )
}

/** Whether the athlete has turned animations off, in which case nothing moves on its own. */
@Composable
fun rememberReducedMotion(): Boolean {
    val context = LocalContext.current
    return remember(context) {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }
}

/**
 * A 3dp accent bar along a tile's bottom edge that fills from the left with [fraction]. Without a fraction a
 * short segment sweeps across, or, with reduced motion, the whole track shows faintly.
 */
@Composable
fun VideoProgressBar(
    fraction: Float?,
    modifier: Modifier = Modifier,
) {
    val accent = Kondis.colors.accent
    val track = accent.copy(alpha = 0.2f)
    val reducedMotion = rememberReducedMotion()
    val sweep =
        if (fraction == null && !reducedMotion) {
            val transition = rememberInfiniteTransition(label = "video-progress")
            val position by transition.animateFloat(
                initialValue = -0.35f,
                targetValue = 1f,
                animationSpec = infiniteRepeatable(tween(1_400, easing = LinearEasing), RepeatMode.Restart),
                label = "video-progress-sweep",
            )
            position
        } else {
            null
        }
    Canvas(modifier.fillMaxWidth().height(3.dp)) {
        drawRect(track)
        when {
            fraction != null -> {
                drawRect(accent, size = Size(size.width * fraction.coerceIn(0f, 1f), size.height))
            }

            sweep != null -> {
                val start = (sweep * size.width).coerceAtLeast(0f)
                val end = ((sweep + 0.35f) * size.width).coerceAtMost(size.width)
                if (end > start) drawRect(accent, topLeft = Offset(start, 0f), size = Size(end - start, size.height))
            }

            else -> {
                drawRect(accent.copy(alpha = 0.45f))
            }
        }
    }
}

/**
 * A video on its way to the activity, shown only to its owner: what is happening and how far along, with a
 * cancel button while it uploads, or, once it has failed, why and a button that removes it.
 */
@Composable
fun VideoUploadTile(
    upload: VideoUpload,
    onRemove: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val failed = upload.phase == VideoUploadPhase.Failed
    val colors = Kondis.colors
    val percent = ((upload.fraction ?: 0f) * 100).roundToInt().coerceIn(0, 100)
    val title =
        when (upload.phase) {
            VideoUploadPhase.Uploading -> {
                tr("uploading_video", percent)
            }

            VideoUploadPhase.Processing -> {
                if (upload.fraction == null) tr("processing_video") else tr("processing_video_progress", percent)
            }

            VideoUploadPhase.Failed -> {
                when (val error = upload.error) {
                    is VideoUploadError.TooLarge -> tr("video_too_large", formatBytes(error.maxBytes))
                    VideoUploadError.NotSupported -> tr("videos_not_supported")
                    is VideoUploadError.ProcessingFailed -> tr("video_processing_failed")
                    is VideoUploadError.UploadFailed, null -> tr("could_not_upload_video")
                }
            }
        }
    val detail =
        when (val error = upload.error) {
            is VideoUploadError.UploadFailed -> error.reason?.let { tr("error_reason", it) }
            is VideoUploadError.ProcessingFailed -> error.reason
            else -> null
        }
    Box(
        modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.small)
            .background(if (failed) colors.dangerSoft else colors.surfaceMuted)
            .testTag("video-upload-tile"),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(
                    min = 64.dp,
                ).padding(start = 14.dp, end = 4.dp, top = 8.dp, bottom = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                if (failed) Icons.Rounded.ErrorOutline else Icons.Rounded.Videocam,
                contentDescription = null,
                tint = if (failed) colors.danger else colors.textMuted,
                modifier = Modifier.size(22.dp),
            )
            Column(
                Modifier
                    .weight(1f)
                    .padding(start = 12.dp, end = 4.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite },
            ) {
                Text(
                    title,
                    style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                    color = if (failed) colors.danger else colors.text,
                )
                detail?.let {
                    Text(
                        it,
                        modifier = Modifier.padding(top = 2.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textMuted,
                    )
                }
            }
            when {
                failed -> {
                    TileButton(tr("remove_video"), onRemove, Modifier.testTag("video-upload-remove"))
                }

                upload.phase == VideoUploadPhase.Uploading -> {
                    TileButton(tr("cancel_video_upload"), onRemove, Modifier.testTag("video-upload-cancel"))
                }
            }
        }
        if (!failed) VideoProgressBar(upload.fraction, Modifier.align(Alignment.BottomStart))
    }
}

@Composable
private fun TileButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    IconButton(onClick = onClick, modifier = modifier) {
        Icon(Icons.Rounded.Close, contentDescription = label, tint = Kondis.colors.textMuted)
    }
}

/** The tiles of every video on its way to an activity, one under another. */
@Composable
fun VideoUploadTiles(
    uploads: List<VideoUpload>,
    onRemove: (String) -> Unit,
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(0.dp),
) {
    if (uploads.isEmpty()) return
    Column(
        modifier.fillMaxWidth().padding(contentPadding).testTag("video-upload-tiles"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        uploads.forEach { upload -> VideoUploadTile(upload, onRemove = { onRemove(upload.key) }) }
    }
}
