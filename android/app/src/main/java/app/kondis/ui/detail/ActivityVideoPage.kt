package app.kondis.ui.detail

import android.graphics.Bitmap
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.annotation.OptIn
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import app.kondis.data.ActivityVideoSource
import app.kondis.model.ActivityImage
import app.kondis.ui.components.ActivityImageSlide
import app.kondis.ui.components.LoadImage

/**
 * A video in the full-screen viewer, played with Media3's own controls. It never starts by itself: the poster
 * shows, under the controls' play button, until the first frame does, and nothing is fetched before the athlete
 * presses play. It pauses when [active] turns false (the viewer moved to another item) and when the app goes to
 * the background, and the player is released when the page leaves the screen.
 */
@Composable
internal fun ActivityVideoPage(
    image: ActivityImage,
    active: Boolean,
    onLoadImage: LoadImage,
    onVideoSource: suspend (String) -> ActivityVideoSource?,
    modifier: Modifier = Modifier,
) {
    val path = image.video
    val source by produceState<ActivityVideoSource?>(initialValue = null, key1 = path) {
        value = path?.let { runCatching { onVideoSource(it) }.getOrNull() }
    }
    val posterPath = image.preview ?: image.thumbnail
    val poster by produceState<Bitmap?>(initialValue = null, key1 = posterPath) {
        value = posterPath?.let { runCatching { onLoadImage(it, null) }.getOrNull() }
    }
    val resolved = source
    if (resolved == null) {
        // Until the stream is known, or when it cannot be played here, the poster stands in, as in the gallery.
        ActivityImageSlide(
            image = image,
            onLoadImage = onLoadImage,
            modifier = modifier,
            contentScale = ContentScale.Fit,
            roundedCorners = false,
            showVideoPill = false,
        )
        return
    }
    Box(modifier.testTag("activity-video-player")) {
        VideoPlayer(resolved, poster, active, Modifier.fillMaxSize())
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun VideoPlayer(
    source: ActivityVideoSource,
    poster: Bitmap?,
    active: Boolean,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val player =
        remember(source.url) {
            ExoPlayer
                .Builder(context)
                .setMediaSourceFactory(DefaultMediaSourceFactory(OkHttpDataSource.Factory(source.client)))
                .build()
                .apply {
                    // Set, not prepared: the controls' play button prepares it, so swiping past fetches nothing.
                    setMediaItem(MediaItem.fromUri(source.url))
                    playWhenReady = false
                }
        }
    DisposableEffect(player) {
        onDispose { player.release() }
    }
    LaunchedEffect(active) {
        if (!active) player.pause()
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, player) {
        val observer =
            LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_PAUSE) player.pause()
            }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    AndroidView(
        modifier = modifier,
        factory = { viewContext ->
            val posterView =
                ImageView(viewContext).apply {
                    scaleType = ImageView.ScaleType.FIT_CENTER
                    importantForAccessibility = ImageView.IMPORTANT_FOR_ACCESSIBILITY_NO
                }
            PlayerView(viewContext).apply {
                layoutParams =
                    ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING)
                controllerAutoShow = true
                // The overlay frame lies over the video and under the controls: the poster goes there, so the
                // play button stays on top of it.
                overlayFrameLayout?.addView(
                    posterView,
                    FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT,
                    ),
                )
                tag = posterView
                this.player = player
                player.addListener(
                    object : Player.Listener {
                        override fun onRenderedFirstFrame() {
                            posterView.visibility = ImageView.GONE
                        }
                    },
                )
            }
        },
        update = { view ->
            (view.tag as? ImageView)?.setImageBitmap(poster)
            if (view.player !== player) view.player = player
        },
        onRelease = { view -> view.player = null },
    )
}
