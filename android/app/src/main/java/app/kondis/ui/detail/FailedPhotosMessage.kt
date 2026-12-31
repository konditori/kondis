package app.kondis.ui.detail

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import app.kondis.data.FailedPhotos
import app.kondis.data.PickedPhoto
import app.kondis.data.cloudflareRay
import app.kondis.data.failureReason
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis

/** Which photos are not on the activity and why, with a button to send again those that another try can help. */
@Composable
internal fun FailedPhotosMessage(
    failed: FailedPhotos,
    onTryAgain: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 12.dp)
            .testTag("activity-photos-failed"),
    ) {
        val messages =
            listOf(
                "photos_too_large" to failed.tooLarge,
                "photos_refused" to failed.refused,
                "photos_not_uploaded" to failed.unsent,
            )
        for ((message, photos) in messages) {
            if (photos.isNotEmpty()) Text(tr(message, photoNames(photos)), color = MaterialTheme.colorScheme.error)
        }
        val reasons =
            listOfNotNull(
                failed.blocked?.let { block ->
                    block.cloudflareRay()?.let { tr("photo_blocked_ray", it) } ?: tr("photo_blocked")
                },
                failed.cause?.let { tr("error_reason", it.failureReason()) },
            )
        for (reason in reasons) {
            Text(
                reason,
                modifier = Modifier.padding(top = 2.dp).testTag("activity-photo-error-detail"),
                style = MaterialTheme.typography.bodySmall,
                color = Kondis.colors.textMuted,
            )
        }
        if (failed.canRetry) TextButton(onClick = onTryAgain) { Text(tr("try_again")) }
    }
}

@Composable
private fun photoNames(photos: List<PickedPhoto>): String {
    val names = photos.take(NAMED_PHOTOS).map { tr("photo_number", it.number) }.joinToString()
    val more = photos.size - NAMED_PHOTOS
    return if (more > 0) tr("photos_and_more", names, more) else names
}

private const val NAMED_PHOTOS = 5
