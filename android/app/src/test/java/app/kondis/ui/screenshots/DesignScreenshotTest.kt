package app.kondis.ui.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.unit.dp
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.ui.NavDisplay
import app.kondis.data.QueuedWorkout
import app.kondis.data.settings.AppSettings
import app.kondis.model.Activity
import app.kondis.model.ActivityAnalysis
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityMetrics
import app.kondis.model.ActivitySplit
import app.kondis.model.BestEffortSummary
import app.kondis.model.SocialUser
import app.kondis.model.Track
import app.kondis.model.UnitSystem
import app.kondis.recording.RecordingMode
import app.kondis.recording.RecordingState
import app.kondis.recording.TrackPoint
import app.kondis.recording.distanceMeters
import app.kondis.ui.AdaptiveSceneStrategy
import app.kondis.ui.FeedKey
import app.kondis.ui.KondisNavigationBar
import app.kondis.ui.KondisNavigationRail
import app.kondis.ui.LIST_PANE
import app.kondis.ui.LoginScreen
import app.kondis.ui.LoginStage
import app.kondis.ui.RecordKey
import app.kondis.ui.detail.ActivityDetailScreen
import app.kondis.ui.detail.DetailUiState
import app.kondis.ui.feed.FeedScreen
import app.kondis.ui.feed.FeedUiState
import app.kondis.ui.record.LiveMapState
import app.kondis.ui.record.RecordChooser
import app.kondis.ui.record.RecordScreen
import app.kondis.ui.record.RecordingUiState
import app.kondis.ui.theme.Kondis
import app.kondis.ui.theme.KondisTheme
import com.github.takahirom.roborazzi.RobolectricDeviceQualifiers
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowLooper
import java.time.Instant

/**
 * Renders the main screens for design review. Run with
 * `./gradlew :app:recordRoborazziDebug --tests '*DesignScreenshotTest*'`;
 * images land in app/build/outputs/roborazzi. Map tiles come from OpenStreetMap,
 * so they only load (and the test only waits for them) while recording.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = RobolectricDeviceQualifiers.Pixel7, application = Application::class)
class DesignScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val recording = System.getProperty("roborazzi.test.record") == "true"

    @Test
    fun feedLight() = capture("feed-light") { FeedShell() }

    @Test
    fun feedDark() = capture("feed-dark", dark = true) { FeedShell() }

    @Test
    fun recordChooser() = capture("record-chooser") { RecordChooserShell() }

    @Test
    fun recordChooserDark() = capture("record-chooser-dark", dark = true) { RecordChooserShell() }

    @Test
    fun recordIdle() =
        capture("record-idle") {
            RecordShell(recordingState(RecordingMode.Idle, pointCount = 1), showNavigation = true)
        }

    @Test
    fun recordRunningHeadingUp() =
        capture("record-running-heading-up") {
            RecordShell(recordingState(RecordingMode.Recording, pointCount = 96))
        }

    @Test
    fun recordRunningNorthUp() =
        capture("record-running-north-up") {
            RecordShell(recordingState(RecordingMode.Recording, pointCount = 96), headingUp = false)
        }

    @Test
    fun recordPaused() =
        capture("record-paused") {
            RecordShell(recordingState(RecordingMode.Paused, pointCount = 96))
        }

    @Test
    fun recordRunningDark() =
        capture("record-running-dark", dark = true) {
            RecordShell(recordingState(RecordingMode.Recording, pointCount = 130))
        }

    @Test
    fun saveActivity() =
        capture("record-save") {
            RecordShell(
                recordingState(RecordingMode.Saving, pointCount = routes.getValue("munksjon").size)
                    .copy(title = "Evening run"),
            )
        }

    @Test
    fun activityDetail() = capture("activity-detail") { ActivityDetailShell() }

    @Test
    @Config(qualifiers = RobolectricDeviceQualifiers.MediumTablet)
    fun tabletFeedAndActivity() = capture("tablet-feed-activity") { TabletShell(showDetail = true) }

    @Test
    @Config(qualifiers = RobolectricDeviceQualifiers.MediumTablet)
    fun tabletNothingSelectedDark() =
        capture("tablet-nothing-selected-dark", dark = true) { TabletShell(showDetail = false) }

    @Test
    fun activityEditor() =
        capture("activity-editor", interact = {
            compose.onNodeWithTag("activity-more-options").performClick()
            compose.onNodeWithTag("activity-edit").performClick()
            compose.onNodeWithTag("activity-detail-list").performScrollToNode(hasTestTag("activity-editor-tags"))
        }) { ActivityDetailShell(tags = listOf("workout", "with_kid")) }

    @Test
    fun signIn() =
        capture("sign-in") {
            LoginScreen(
                settings = AppSettings(serverUrl = "https://kondis.example.com"),
                loginStage = LoginStage.DirectReady("https://kondis.example.com"),
                errorMessage = null,
                isReauth = false,
                onCheckServer = {},
                onStartBrowserSignIn = {},
                onLogin = { _, _ -> },
            )
        }

    private fun capture(
        name: String,
        dark: Boolean = false,
        interact: () -> Unit = {},
        content: @Composable () -> Unit,
    ) {
        compose.setContent {
            KondisTheme(darkTheme = dark) {
                Box(Modifier.fillMaxSize().background(Kondis.colors.page)) {
                    content()
                    Box(Modifier.fillMaxWidth().height(4.dp).background(Kondis.colors.accent))
                }
            }
        }
        interact()
        if (recording) waitForTiles()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    @Composable
    private fun ActivityDetailShell(tags: List<String>? = null) {
        val run = activities.first()
        ActivityDetailScreen(
            state =
                DetailUiState(
                    activity =
                        ActivityDetail(
                            id = run.id,
                            sport = run.sport,
                            name = run.name,
                            description = run.description,
                            excludeFromRankings = false,
                            tags = tags ?: run.tags,
                            startedAt = run.startedAt,
                            timezoneOffsetMinutes = 60,
                            metrics = run.metrics,
                            createdAt = run.createdAt,
                            updatedAt = run.updatedAt,
                            track = run.track,
                            analysis =
                                ActivityAnalysis(
                                    splits =
                                        (0 until 6).map { km ->
                                            ActivitySplit(
                                                1_000.0,
                                                300.0 + km * 4,
                                                km * 300.0,
                                                km * 300.0 + 300,
                                                150 + km,
                                                2.0,
                                            )
                                        },
                                    profile = emptyList(),
                                    route = emptyList(),
                                ),
                            bestEfforts = null,
                            matchedRouteCount = 4,
                            athlete = run.athlete,
                            likeCount = 2,
                            commentCount = 3,
                            viewerLiked = true,
                        ),
                ),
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
            onLoadImage = { null },
        )
    }

    /** Lets OkHttp and osmdroid fetch tiles on their own threads and post results back. */
    private fun waitForTiles() {
        repeat(40) {
            Thread.sleep(250)
            ShadowLooper.idleMainLooper()
            compose.mainClock.advanceTimeBy(100)
            compose.waitForIdle()
        }
    }

    /** A wide window: the rail, and the feed beside the activity it opened (or the placeholder). */
    @Composable
    private fun TabletShell(showDetail: Boolean) {
        val backStack = remember { listOfNotNull(FeedKey, TabletDetailKey.takeIf { showDetail }) }
        Row(Modifier.fillMaxSize()) {
            KondisNavigationRail(current = FeedKey, onSelect = {})
            NavDisplay(
                backStack = backStack,
                modifier = Modifier.weight(1f),
                onBack = {},
                sceneStrategies = listOf(AdaptiveSceneStrategy(wide = true, twoPane = true)),
                entryProvider = { key ->
                    if (key == FeedKey) {
                        NavEntry(key, metadata = mapOf(LIST_PANE to true)) { FeedContent() }
                    } else {
                        NavEntry(key) { ActivityDetailShell() }
                    }
                },
            )
        }
    }

    @Composable
    private fun FeedShell() {
        Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f)) { FeedContent() }
            KondisNavigationBar(current = FeedKey, onSelect = {})
        }
    }

    @Composable
    private fun FeedContent() {
        FeedScreen(
            state =
                FeedUiState(
                    activities = activities,
                    total = activities.size,
                    queuedWorkouts =
                        listOf(
                            QueuedWorkout(
                                "local-1",
                                "Lunch run",
                                Instant.now().minusSeconds(3_600).toString(),
                                true,
                            ),
                        ),
                ),
            units = UnitSystem.Metric,
            onSearchChange = {},
            onRefresh = {},
            onLoadMore = {},
            onLike = { _, _ -> },
            onSyncQueuedWorkouts = {},
            onActivityClick = {},
            onPeopleClick = {},
        )
    }

    @Composable
    private fun RecordShell(
        state: RecordingUiState,
        headingUp: Boolean = true,
        showNavigation: Boolean = false,
    ) {
        Column(Modifier.fillMaxSize()) {
            // The vector map's native renderer can't run under Robolectric; inspection mode shows its ground.
            Box(Modifier.weight(1f)) {
                CompositionLocalProvider(LocalInspectionMode provides true) {
                    RecordScreen(
                        state = state,
                        units = UnitSystem.Metric,
                        onSportChange = {},
                        onStart = {},
                        onPause = {},
                        onResume = {},
                        onFinish = {},
                        onTitleChange = {},
                        onSaveReview = {},
                        onDiscard = {},
                        onShareLive = {},
                        onReset = {},
                        onBack = {},
                        mapState = remember { LiveMapState().apply { this.headingUp = headingUp } },
                    )
                }
            }
            if (showNavigation) KondisNavigationBar(current = RecordKey, onSelect = {})
        }
    }

    @Composable
    private fun RecordChooserShell() {
        Column(Modifier.fillMaxSize()) {
            RecordChooser(onGpsActivity = {}, onStrength = {}, modifier = Modifier.weight(1f))
            KondisNavigationBar(current = RecordKey, onSelect = {})
        }
    }

    private fun recordingState(
        mode: RecordingMode,
        pointCount: Int,
    ): RecordingUiState {
        val route = routes.getValue("munksjon").take(pointCount)
        // Pace the route at about 5:10 per kilometre, ending now.
        val distances = route.zipWithNext { a, b -> distanceMeters(a.point(), b.point()) }
        val total = distances.sum()
        val seconds = total / 3.22
        val start = Instant.now().minusMillis((seconds * 1_000).toLong())
        var travelled = 0.0
        val points =
            route.mapIndexed { index, coordinate ->
                if (index > 0) travelled += distances[index - 1]
                coordinate.point(start.plusMillis((travelled / 3.22 * 1_000).toLong()))
            }
        val recordingPoints = if (mode == RecordingMode.Idle) emptyList() else points
        return RecordingUiState(
            recording =
                RecordingState(
                    mode = mode,
                    startedAt = start,
                    elapsedSeconds = if (mode == RecordingMode.Idle) 0 else seconds.toLong() + 1_620,
                    distanceMeters = if (mode == RecordingMode.Idle) 0.0 else total + 4_980,
                    points = recordingPoints,
                ),
            sport = "run",
            gpsFix = points.last(),
        )
    }

    private data class Coordinate(
        val latitude: Double,
        val longitude: Double,
    ) {
        fun point(at: Instant = Instant.now()) = TrackPoint(latitude, longitude, null, at, 4f)
    }

    private companion object {
        val routes: Map<String, List<Coordinate>> by lazy {
            val text =
                DesignScreenshotTest::class.java
                    .getResource("/screenshots/routes.json")!!
                    .readText()
            Json.parseToJsonElement(text).jsonObject.mapValues { (_, value) ->
                value.jsonArray.map { pair ->
                    val (latitude, longitude) = pair.jsonArray.map { it.jsonPrimitive.content.toDouble() }
                    Coordinate(latitude, longitude)
                }
            }
        }

        fun track(name: String) =
            Track(
                type = "LineString",
                coordinates = routes.getValue(name).map { listOf(it.longitude, it.latitude) },
            )

        fun metrics(
            seconds: Double,
            meters: Double,
            elevation: Double,
        ) = ActivityMetrics(
            elapsedTime = seconds + 60,
            movingTime = seconds,
            distance = meters,
            elevationGain = elevation,
            elevationLoss = elevation,
            avgSpeed = meters / seconds,
            maxSpeed = null,
            avgHr = 151,
            maxHr = 172,
            avgCadence = null,
            maxCadence = null,
            avgPower = null,
            maxPower = null,
            normalizedPower = null,
            calories = 640.0,
        )

        val activities =
            listOf(
                Activity(
                    id = "djurgarden",
                    sport = "run",
                    name = "Djurgården x2",
                    description = "Catching the early morning in the green areas of Stockholm ☀️",
                    excludeFromRankings = false,
                    tags = listOf("long_run"),
                    startedAt = Instant.now().minusSeconds(3 * 3_600).toString(),
                    timezoneOffsetMinutes = 60,
                    metrics = metrics(4_480.0, 14_120.0, 64.0),
                    createdAt = "2026-12-01T06:00:00Z",
                    updatedAt = "2026-12-01T06:00:00Z",
                    topBestEfforts = listOf(BestEffortSummary("10k", 2_640.0, 2, 1)),
                    achievementCount = 3,
                    track = track("djurgarden"),
                    athlete = SocialUser("john", "John", "Doe"),
                    likeCount = 2,
                    commentCount = 3,
                    viewerLiked = true,
                ),
                Activity(
                    id = "lidingo",
                    sport = "ride",
                    name = "Island ride",
                    description = "Cold afternoon but beautiful sunset.",
                    excludeFromRankings = false,
                    tags = listOf("commute"),
                    startedAt = Instant.now().minusSeconds(27 * 3_600).toString(),
                    timezoneOffsetMinutes = 60,
                    metrics = metrics(6_720.0, 41_300.0, 212.0),
                    createdAt = "2026-11-30T15:00:00Z",
                    updatedAt = "2026-11-30T15:00:00Z",
                    track = track("lidingo"),
                    athlete = SocialUser("sofia", "Sofia", "Berg"),
                    likeCount = 2,
                    commentCount = 1,
                ),
            )
    }
}

private data object TabletDetailKey : NavKey
