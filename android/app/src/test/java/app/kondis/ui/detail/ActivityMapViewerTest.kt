package app.kondis.ui.detail

import android.app.Application
import android.net.ConnectivityManager
import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import app.kondis.model.ActivityDetail
import app.kondis.model.Track
import app.kondis.model.UnitSystem
import app.kondis.ui.components.StaticOsmRenderer
import app.kondis.ui.theme.KondisTheme
import kotlinx.coroutines.CompletableDeferred
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Polyline
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog

/** The full-screen map of an activity. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityMapViewerTest {
    @get:Rule
    val compose = createComposeRule()

    private val simplified = Track("LineString", listOf(listOf(18.0, 59.0), listOf(18.1, 59.1)))
    private val recorded = Track("LineString", List(101) { listOf(18.0 + it * 0.001, 59.0 + it * 0.001) })
    private val tileServer = StaticOsmRenderer.tileServer

    @Before
    fun stayOffline() {
        StaticOsmRenderer.tileServer = "http://127.0.0.1:1"
        val connectivity =
            ApplicationProvider.getApplicationContext<Application>().getSystemService(ConnectivityManager::class.java)
        shadowOf(connectivity).setActiveNetworkInfo(null)
    }

    @After
    fun tearDown() {
        StaticOsmRenderer.tileServer = tileServer
    }

    /** Opens the map of an activity whose recorded track is what [load] returns. */
    private fun openMap(load: suspend () -> Track?): MapView {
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
                track = simplified,
                analysis = null,
                bestEfforts = null,
                matchedRouteCount = null,
            )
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
                    onLoadImage = { _, _ -> null },
                    onLoadRecordedTrack = load,
                )
            }
        }
        val map = "Activity route map"
        compose.waitUntil(20_000) { compose.onAllNodes(hasContentDescription(map)).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription(map).performClick()
        compose.waitForIdle()
        return ShadowDialog
            .getLatestDialog()
            .window!!
            .decorView
            .descendants()
            .filterIsInstance<MapView>()
            .single()
    }

    private fun View.descendants(): Sequence<View> =
        sequence {
            yield(this@descendants)
            if (this@descendants is ViewGroup) for (at in 0 until childCount) yieldAll(getChildAt(at).descendants())
        }

    private fun MapView.points() =
        overlays
            .filterIsInstance<Polyline>()
            .single()
            .actualPoints.size

    @Test
    fun `the map shows the simplified track until the recorded one is there, and stays where it was moved`() {
        val answer = CompletableDeferred<Track?>()
        val map = openMap { answer.await() }
        assertEquals(2, map.points())

        compose.runOnUiThread { map.controller.setZoom(15.0) }
        answer.complete(recorded)
        compose.waitForIdle()
        assertEquals(101, map.points())
        assertEquals(15.0, map.zoomLevelDouble, 0.0)
    }

    @Test
    fun `the map keeps the simplified track when the recorded one cannot be had`() {
        val map = openMap { null }
        compose.waitForIdle()
        assertEquals(2, map.points())
    }
}
