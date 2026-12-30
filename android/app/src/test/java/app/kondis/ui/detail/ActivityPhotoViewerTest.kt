package app.kondis.ui.detail

import android.app.Application
import android.graphics.Bitmap
import android.view.View
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import app.kondis.data.ActivityVideoSource
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityImage
import app.kondis.model.UnitSystem
import app.kondis.ui.theme.KondisTheme
import kotlinx.coroutines.CompletableDeferred
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog
import java.util.concurrent.atomic.AtomicInteger

/** The photos and videos of an activity, full screen. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w400dp-h800dp")
class ActivityPhotoViewerTest {
    @get:Rule
    val compose = createComposeRule()

    /** The paths asked for since the viewer was opened. */
    private val asked = mutableListOf<String>()

    /** Photos that wait here before they load. */
    private val held = mutableMapOf<String, CompletableDeferred<Unit>>()
    private val videoRequests = AtomicInteger()

    private fun photo(number: Int) =
        ActivityImage(
            id = "$number",
            thumbnail = "/thumbnail/$number",
            preview = "/preview/$number",
            original = "/original/$number",
        )

    private fun video(number: Int) = photo(number).copy(kind = "video", video = "/video/$number")

    /** Opens the viewer on [number] of [images], counting from 1. */
    private fun open(
        number: Int,
        images: List<ActivityImage>,
    ) {
        val activity =
            ActivityDetail(
                id = "a",
                sport = "run",
                name = "Run",
                description = null,
                excludeFromRankings = false,
                startedAt = "2026-12-20T10:00:00Z",
                timezoneOffsetMinutes = 60,
                metrics = null,
                createdAt = "2026-12-20T11:00:00Z",
                updatedAt = "2026-12-20T11:00:00Z",
                track = null,
                analysis = null,
                bestEfforts = null,
                matchedRouteCount = null,
                images = images,
            )
        val client =
            OkHttpClient
                .Builder()
                .addInterceptor { chain ->
                    videoRequests.incrementAndGet()
                    chain.proceed(chain.request())
                }.build()
        compose.setContent {
            KondisTheme(darkTheme = false) {
                ActivityDetailScreen(
                    state = DetailUiState(activity = activity),
                    units = UnitSystem.Metric,
                    onBack = {},
                    onMatchedRoutes = {},
                    onBestEfforts = { _, _ -> },
                    onDiscussion = {},
                    onDeleted = {},
                    onUpdate = { _, _ -> },
                    onDelete = {},
                    onRefresh = {},
                    onLike = {},
                    onAddImages = {},
                    onLoadImage = { path, _ ->
                        asked += path
                        held[path]?.await()
                        Bitmap.createBitmap(4, 3, Bitmap.Config.ARGB_8888)
                    },
                    onVideoSource = { ActivityVideoSource("http://127.0.0.1:1$it", client) },
                )
            }
        }
        compose.waitForIdle()
        asked.clear()
        val kind = if (images[number - 1].isVideo) "Video" else "Photo"
        compose.onNodeWithContentDescription("$kind $number of ${images.size}").performClick()
        compose.waitForIdle()
    }

    private fun swipe(
        number: Int,
        count: Int,
    ) {
        // The page behind the viewer has a node with the same words, before the viewer's own.
        val pages = compose.onAllNodes(hasContentDescription("$number of $count", substring = true))
        pages[pages.fetchSemanticsNodes().lastIndex].performTouchInput { swipeLeft() }
        compose.waitForIdle()
    }

    private fun View.descendants(): Sequence<View> =
        sequence {
            yield(this@descendants)
            if (this@descendants is ViewGroup) for (at in 0 until childCount) yieldAll(getChildAt(at).descendants())
        }

    @OptIn(UnstableApi::class)
    private fun players() =
        ShadowDialog
            .getLatestDialog()
            .window!!
            .decorView
            .descendants()
            .filterIsInstance<PlayerView>()
            .map { it.player as ExoPlayer }
            .toList()

    @Test
    fun `the photos next to the one shown load once it is there`() {
        val shown = CompletableDeferred<Unit>()
        held["/preview/3"] = shown
        open(3, List(6) { photo(it + 1) })
        assertEquals(setOf("/preview/3"), asked.toSet())

        shown.complete(Unit)
        compose.waitForIdle()
        assertEquals(setOf("/preview/2", "/preview/3", "/preview/4"), asked.toSet())

        swipe(3, 6)
        assertEquals(setOf("/preview/2", "/preview/3", "/preview/4", "/preview/5"), asked.toSet())
    }

    @OptIn(UnstableApi::class)
    @Test
    fun `a video next to the photo shown neither plays nor downloads, and its player goes when it is out of reach`() {
        open(1, listOf(photo(1), video(2), photo(3), photo(4), photo(5)))
        val player = players().single()
        assertFalse(player.playWhenReady)
        assertEquals(Player.STATE_IDLE, player.playbackState)

        for (number in 1..3) swipe(number, 5)
        assertTrue(players().isEmpty())
        assertTrue(player.isReleased)
        assertEquals(0, videoRequests.get())
    }

    @OptIn(UnstableApi::class)
    @Test
    fun `closing the viewer releases the player of a video next to the photo shown`() {
        open(1, listOf(photo(1), video(2)))
        val player = players().single()
        compose.onNodeWithContentDescription("Close photos").performClick()
        compose.waitForIdle()
        assertTrue(player.isReleased)
    }
}
