package app.kondis.ui.components

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import app.kondis.model.ActivityImage
import app.kondis.ui.i18n.tr

@Composable
fun ActivityImageSlide(
    image: ActivityImage,
    onLoadImage: LoadImage,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
    roundedCorners: Boolean = true,
    showCaption: Boolean = true,
    /** For a video, the duration pill in the corner; off where the slide plays the video itself. */
    showVideoPill: Boolean = true,
    compactPill: Boolean = false,
) {
    val path = image.preview ?: image.original ?: image.thumbnail
    // Known after the first layout; loading waits for it.
    var size by remember { mutableStateOf<IntSize?>(null) }
    val bitmap by produceState<Bitmap?>(initialValue = null, path, size) {
        val target = size ?: return@produceState
        value = path?.let { runCatching { onLoadImage(it, target) }.getOrNull() }
    }
    Box(
        modifier =
            modifier
                .onSizeChanged { size = it }
                .then(if (roundedCorners) Modifier.clip(RoundedCornerShape(12.dp)) else Modifier),
    ) {
        bitmap?.let {
            Image(
                bitmap = it.asImageBitmap(),
                contentDescription = image.caption ?: tr(if (image.isVideo) "activity_video" else "activity_photo"),
                modifier = Modifier.fillMaxSize(),
                contentScale = contentScale,
            )
        }
        // The pill sits in the corner, above the caption when there is one.
        Column(Modifier.align(Alignment.BottomStart).fillMaxWidth()) {
            if (showVideoPill) VideoPillOverlay(image, compact = compactPill)
            image.caption?.takeIf { showCaption && it.isNotBlank() }?.let { caption ->
                Text(
                    text = caption,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .background(MaterialTheme.colorScheme.scrim.copy(alpha = 0.65f))
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                    color = MaterialTheme.colorScheme.onPrimary,
                )
            }
        }
    }
}
