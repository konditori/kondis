package app.kondis.ui.record

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.MyLocation
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.Track
import app.kondis.model.UnitSystem
import app.kondis.model.formatDistance
import app.kondis.model.formatDuration
import app.kondis.model.formatPace
import app.kondis.model.formatSpeed
import app.kondis.model.sportLabel
import app.kondis.recording.RecordingMode
import app.kondis.recording.TrackPoint
import app.kondis.recording.courseBearing
import app.kondis.recording.isActive
import app.kondis.recording.recentSpeedMetersPerSecond
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.KondisOutlinedButton
import app.kondis.ui.components.StatItem
import app.kondis.ui.components.StatStrip
import app.kondis.ui.components.StaticRoutePreview
import app.kondis.ui.components.sportIcon
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis

@Composable
fun RecordRoute(
    units: UnitSystem,
    onBack: () -> Unit,
    onActivitySaved: (String) -> Unit,
    viewModel: RecordingViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.savedActivityId) {
        state.savedActivityId?.let { id ->
            viewModel.consumeSavedActivity()
            onActivitySaved(id)
        }
    }
    val context = LocalContext.current
    val permissions =
        buildList {
            add(Manifest.permission.ACCESS_FINE_LOCATION)
            add(Manifest.permission.ACCESS_COARSE_LOCATION)
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
        }.toTypedArray()
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
            if (state.recording.mode == RecordingMode.Paused) {
                // Also when the answer is no: the recording then says why it stays paused.
                viewModel.resume()
            } else if (results[Manifest.permission.ACCESS_FINE_LOCATION] == true) {
                viewModel.warmUpGps()
                viewModel.start()
            }
        }
    val hasLocationPermission =
        ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED

    // Also after a workout is saved or discarded, so the next one starts with a fix.
    val idle = state.recording.mode == RecordingMode.Idle
    LifecycleStartEffect(viewModel, hasLocationPermission, idle) {
        if (hasLocationPermission && idle) viewModel.warmUpGps()
        onStopOrDispose { viewModel.stopGpsWarmup() }
    }

    RecordScreen(
        state = state,
        units = units,
        onSportChange = viewModel::setSport,
        onStart = { if (hasLocationPermission) viewModel.start() else launcher.launch(permissions) },
        onPause = viewModel::pause,
        onResume = { if (hasLocationPermission) viewModel.resume() else launcher.launch(permissions) },
        onFinish = viewModel::finish,
        onTitleChange = viewModel::setTitle,
        onSaveReview = viewModel::saveReview,
        onDiscard = viewModel::discard,
        onShareLive = viewModel::shareLive,
        onReset = viewModel::reset,
        onBack = onBack,
    )
}

@Composable
fun RecordScreen(
    state: RecordingUiState,
    units: UnitSystem,
    onSportChange: (String) -> Unit,
    onStart: () -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onFinish: () -> Unit,
    onTitleChange: (String) -> Unit,
    onSaveReview: () -> Unit,
    onDiscard: () -> Unit,
    onShareLive: () -> Unit,
    onReset: () -> Unit,
    onBack: (() -> Unit)? = null,
    mapState: LiveMapState = remember { LiveMapState() },
) {
    val recording = state.recording
    if (recording.mode == RecordingMode.Saving || recording.mode == RecordingMode.Saved) {
        PostRecordingScreen(
            state = state,
            units = units,
            onTitleChange = onTitleChange,
            onSave = onSaveReview,
            onDiscard = onDiscard,
            onDone = onReset,
        )
        return
    }
    val location = recording.points.lastOrNull() ?: state.gpsFix
    val heading = courseBearing(recording.points)
    val density = LocalDensity.current
    var panelHeightPx by remember { mutableIntStateOf(0) }

    Box(Modifier.fillMaxSize().background(Kondis.colors.surfaceMuted)) {
        LiveRouteMap(
            points = recording.points,
            location = location,
            approximateLocation = state.approximateLocation,
            heading = heading,
            moving = recording.recentSpeedMetersPerSecond() != null,
            state = mapState,
            obscuredBottom = with(density) { panelHeightPx.toDp() },
            modifier = Modifier.fillMaxSize(),
        )
        // Back to the Record chooser, until a recording starts and the record screen is the only screen.
        if (onBack != null && !recording.mode.isActive) {
            MapControlButton(
                onClick = onBack,
                description = tr("back"),
                modifier = Modifier.align(Alignment.TopStart).statusBarsPadding().padding(top = 12.dp, start = 12.dp),
            ) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = null, tint = Kondis.colors.text)
            }
        }
        MapControls(
            mapState = mapState,
            modifier = Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(top = 12.dp, end = 12.dp),
        )
        RecordPanel(
            state = state,
            units = units,
            location = location,
            onSportChange = onSportChange,
            onStart = onStart,
            onPause = onPause,
            onResume = onResume,
            onFinish = onFinish,
            onDiscard = onDiscard,
            onShareLive = onShareLive,
            onReset = onReset,
            modifier = Modifier.align(Alignment.BottomCenter).onSizeChanged { panelHeightPx = it.height },
        )
    }
}

@Composable
private fun MapControls(
    mapState: LiveMapState,
    modifier: Modifier = Modifier,
) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        MapControlButton(
            onClick = { mapState.headingUp = !mapState.headingUp },
            description = if (mapState.headingUp) tr("map_switch_north_up") else tr("map_switch_heading_up"),
        ) {
            CompassNeedle(rotation = mapState.orientation, active = mapState.headingUp)
        }
        if (!mapState.following) {
            MapControlButton(
                onClick = { mapState.following = true },
                description = tr("map_follow_me"),
            ) {
                Icon(Icons.Rounded.MyLocation, contentDescription = null, tint = Kondis.colors.text)
            }
        }
    }
}

@Composable
private fun MapControlButton(
    onClick: () -> Unit,
    description: String,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Surface(
        onClick = onClick,
        modifier = modifier.size(44.dp).semantics { contentDescription = description },
        shape = MaterialTheme.shapes.small,
        color = Kondis.colors.surface,
        border = BorderStroke(1.dp, Kondis.colors.border),
    ) {
        Box(contentAlignment = Alignment.Center) { content() }
    }
}

/** North half in orange. The needle turns with the map so it always points north. */
@Composable
private fun CompassNeedle(
    rotation: Float,
    active: Boolean,
) {
    val north = Kondis.colors.accent
    val south = if (active) Kondis.colors.borderStrong else Kondis.colors.border
    val outline = Kondis.colors.text
    Canvas(Modifier.size(22.dp).rotate(rotation)) {
        val centerX = size.width / 2
        val centerY = size.height / 2
        val halfWidth = size.width * 0.22f
        val northPath =
            Path().apply {
                moveTo(centerX, 0f)
                lineTo(centerX + halfWidth, centerY)
                lineTo(centerX - halfWidth, centerY)
                close()
            }
        val southPath =
            Path().apply {
                moveTo(centerX, size.height)
                lineTo(centerX + halfWidth, centerY)
                lineTo(centerX - halfWidth, centerY)
                close()
            }
        drawPath(northPath, north)
        drawPath(southPath, south)
        drawCircle(outline, radius = 1.6.dp.toPx(), center = Offset(centerX, centerY))
    }
}

@Composable
private fun RecordPanel(
    state: RecordingUiState,
    units: UnitSystem,
    location: TrackPoint?,
    onSportChange: (String) -> Unit,
    onStart: () -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onFinish: () -> Unit,
    onDiscard: () -> Unit,
    onShareLive: () -> Unit,
    onReset: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val recording = state.recording
    val isRide = state.sport in setOf("ride", "mountain_bike_ride", "gravel_ride", "e_bike_ride", "virtual_ride")
    val paused = recording.mode == RecordingMode.Paused
    Column(modifier.fillMaxWidth().background(Kondis.colors.surface)) {
        Hairline()
        Column(
            Modifier.fillMaxWidth().navigationBarsPadding().padding(
                start = 20.dp,
                top = 14.dp,
                end = 20.dp,
                bottom = 16.dp,
            ),
        ) {
            RecordStatusLine(state = state, location = location)
            Text(
                formatDuration(recording.elapsedSeconds.toDouble()),
                modifier = Modifier.padding(top = 2.dp),
                style = MaterialTheme.typography.displayLarge,
                color = if (paused) Kondis.colors.textMuted else Kondis.colors.text,
                maxLines = 1,
            )
            Hairline(Modifier.padding(top = 10.dp))
            // Live pace means nothing while standing still, so a pause shows the average instead.
            val speed =
                if (paused) {
                    recording.distanceMeters.takeIf { recording.elapsedSeconds > 0 }?.div(recording.elapsedSeconds)
                } else {
                    recording.recentSpeedMetersPerSecond()
                }
            StatStrip(
                listOf(
                    StatItem(tr("distance"), formatDistance(recording.distanceMeters, units)),
                    when {
                        isRide && paused -> StatItem(tr("average_speed"), formatSpeed(speed, units))
                        isRide -> StatItem(tr("speed"), formatSpeed(speed, units))
                        paused -> StatItem(tr("average_pace"), formatPace(speed, units))
                        else -> StatItem(tr("pace"), formatPace(speed, units))
                    },
                ),
                valueSize = 34.dp,
                edgePadding = 0.dp,
            )
            Hairline()
            Box(Modifier.padding(top = 16.dp)) {
                RecordActions(
                    state = state,
                    onSportChange = onSportChange,
                    onStart = onStart,
                    onPause = onPause,
                    onResume = onResume,
                    onFinish = onFinish,
                    onDiscard = onDiscard,
                    onShareLive = onShareLive,
                    onReset = onReset,
                )
            }
        }
    }
}

@Composable
private fun RecordStatusLine(
    state: RecordingUiState,
    location: TrackPoint?,
) {
    val recording = state.recording
    val accuracy = location?.accuracyMeters ?: Float.MAX_VALUE
    val (gpsText, gpsColor) =
        when {
            location == null -> tr("looking_for_gps") to Kondis.colors.warning
            accuracy > 30f -> tr("gps_signal_weak") to Kondis.colors.warning
            else -> tr("gps_ready") to Kondis.colors.success
        }
    Row(verticalAlignment = Alignment.CenterVertically) {
        // Before the start, the sport picker below already names the sport.
        val status =
            when (recording.mode) {
                RecordingMode.Recording -> tr("recording_status_recording") to Kondis.colors.accent
                RecordingMode.Paused -> tr("paused") to Kondis.colors.borderStrong
                else -> null
            }
        if (status != null) {
            Box(Modifier.size(8.dp).background(status.second, CircleShape))
            Text(
                "${status.first}, ${sportLabel(state.sport).lowercase()}",
                modifier = Modifier.padding(start = 8.dp),
                style = MaterialTheme.typography.labelLarge,
            )
        }
        Spacer(Modifier.weight(1f))
        Box(Modifier.size(6.dp).background(gpsColor, CircleShape))
        Text(
            gpsText,
            modifier = Modifier.padding(start = 6.dp),
            style = MaterialTheme.typography.labelMedium,
            color = Kondis.colors.textMuted,
        )
    }
}

@Composable
private fun RecordActions(
    state: RecordingUiState,
    onSportChange: (String) -> Unit,
    onStart: () -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onFinish: () -> Unit,
    onDiscard: () -> Unit,
    onShareLive: () -> Unit,
    onReset: () -> Unit,
) {
    var showDiscardDialog by remember { mutableStateOf(false) }
    val recording = state.recording
    when (recording.mode) {
        RecordingMode.Idle -> {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                ActivityTypePicker(selectedSport = state.sport, enabled = true, onSportChange = onSportChange)
                KondisButton(onClick = onStart, modifier = Modifier.fillMaxWidth().height(56.dp)) {
                    Icon(Icons.Rounded.PlayArrow, contentDescription = null)
                    Text(
                        tr("recording_start"),
                        modifier = Modifier.padding(start = 8.dp),
                        style = MaterialTheme.typography.titleMedium,
                    )
                }
            }
        }

        RecordingMode.Recording -> {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                KondisOutlinedButton(onClick = onPause, modifier = Modifier.weight(1f).height(56.dp)) {
                    Icon(Icons.Rounded.Pause, contentDescription = null)
                    Text(
                        tr("pause"),
                        modifier = Modifier.padding(start = 8.dp),
                        style = MaterialTheme.typography.titleMedium,
                    )
                }
                KondisOutlinedButton(
                    onClick = onShareLive,
                    modifier = Modifier.size(56.dp),
                    contentPadding = PaddingValues(0.dp),
                ) {
                    Icon(Icons.Outlined.Share, contentDescription = tr("share_live_tracking"))
                }
            }
        }

        RecordingMode.Paused -> {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                recording.errorMessage?.let { RecordingErrorText(it) }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    KondisOutlinedButton(onClick = onResume, modifier = Modifier.weight(1f).height(56.dp)) {
                        Icon(Icons.Rounded.PlayArrow, contentDescription = null)
                        Text(
                            tr("resume"),
                            modifier = Modifier.padding(start = 8.dp),
                            style = MaterialTheme.typography.titleMedium,
                        )
                    }
                    KondisButton(
                        onClick = onFinish,
                        enabled = recording.hasLocation,
                        modifier = Modifier.weight(1f).height(56.dp),
                    ) {
                        Icon(Icons.Rounded.Stop, contentDescription = null)
                        Text(
                            tr("finish"),
                            modifier = Modifier.padding(start = 8.dp),
                            style = MaterialTheme.typography.titleMedium,
                        )
                    }
                }
                // The only way out without a GPS fix, when there is nothing to finish.
                TextButton(onClick = { showDiscardDialog = true }, modifier = Modifier.fillMaxWidth()) {
                    Text(tr("discard_activity"), color = Kondis.colors.danger)
                }
                if (showDiscardDialog) DiscardDialog(onDiscard, onDismiss = { showDiscardDialog = false })
            }
        }

        RecordingMode.Error -> {
            Column {
                RecordingErrorText(recording.errorMessage ?: tr("recording_failed"))
                KondisOutlinedButton(onClick = onReset, modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) {
                    Text(tr("dismiss"))
                }
            }
        }

        // These modes show PostRecordingScreen instead of this panel.
        RecordingMode.Saving, RecordingMode.Saved -> {}
    }
}

@Composable
private fun RecordingErrorText(
    message: String,
    modifier: Modifier = Modifier,
) {
    Text(
        message,
        modifier = modifier,
        color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodyLarge,
    )
}

@Composable
private fun PostRecordingScreen(
    state: RecordingUiState,
    units: UnitSystem,
    onTitleChange: (String) -> Unit,
    onSave: () -> Unit,
    onDiscard: () -> Unit,
    onDone: () -> Unit,
) {
    var showDiscardDialog by remember { mutableStateOf(false) }
    val recording = state.recording
    val saved = recording.mode == RecordingMode.Saved
    val track =
        remember(recording.points) {
            Track(
                type = "LineString",
                coordinates = recording.points.map { point -> listOf(point.longitude, point.latitude) },
            )
        }
    LazyColumn(
        modifier = Modifier.fillMaxSize().background(Kondis.colors.page),
        contentPadding = PaddingValues(bottom = 28.dp),
    ) {
        item {
            app.kondis.ui.components.KondisTopBar(
                title = if (saved) tr("activity_saved") else tr("save_activity"),
                modifier = Modifier.statusBarsPadding(),
                actions = {
                    if (saved) TextButton(onClick = onDone) { Text(tr("done")) }
                },
            )
        }
        item {
            if (recording.points.size > 1) {
                StaticRoutePreview(track = track, modifier = Modifier.fillMaxWidth().height(260.dp))
                Hairline()
            } else {
                Text(
                    tr("no_gps_trace"),
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 24.dp),
                    style = MaterialTheme.typography.bodyLarge,
                    color = Kondis.colors.textMuted,
                )
            }
        }
        item {
            Column(Modifier.background(Kondis.colors.surface)) {
                StatStrip(
                    listOf(
                        StatItem(tr("distance"), formatDistance(recording.distanceMeters, units)),
                        StatItem(tr("time"), formatDuration(recording.elapsedSeconds.toDouble())),
                    ),
                    valueSize = 28.dp,
                    horizontalPadding = 20.dp,
                )
                Hairline()
            }
        }
        item {
            Column(Modifier.padding(horizontal = 20.dp, vertical = 20.dp)) {
                Text(tr("activity_title"), style = MaterialTheme.typography.labelLarge)
                OutlinedTextField(
                    value = state.title,
                    onValueChange = onTitleChange,
                    modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                    enabled = !state.uploading && !saved,
                    singleLine = true,
                )
            }
        }
        item {
            Column(Modifier.padding(horizontal = 20.dp)) {
                when {
                    state.uploading -> {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                            Text(
                                tr("uploading_activity"),
                                modifier = Modifier.padding(start = 12.dp),
                                style = MaterialTheme.typography.bodyLarge,
                            )
                        }
                    }

                    saved -> {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.Check, contentDescription = null, tint = Kondis.colors.success)
                            Text(
                                tr("saved_will_upload_when_reachable"),
                                modifier = Modifier.padding(start = 10.dp),
                                style = MaterialTheme.typography.bodyLarge,
                            )
                        }
                    }

                    else -> {
                        recording.errorMessage?.let { RecordingErrorText(it, Modifier.padding(bottom = 12.dp)) }
                        KondisButton(onClick = onSave, modifier = Modifier.fillMaxWidth().height(56.dp)) {
                            Text(tr("save_activity"), style = MaterialTheme.typography.titleMedium)
                        }
                        TextButton(
                            onClick = { showDiscardDialog = true },
                            modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                        ) {
                            Text(tr("discard_activity"), color = Kondis.colors.danger)
                        }
                    }
                }
            }
        }
    }
    if (showDiscardDialog) DiscardDialog(onDiscard, onDismiss = { showDiscardDialog = false })
}

@Composable
private fun DiscardDialog(
    onDiscard: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr("discard_activity")) },
        text = { Text(tr("discard_activity_confirmation")) },
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                onDiscard()
            }) { Text(tr("discard"), color = Kondis.colors.danger) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(tr("keep_activity")) } },
    )
}

private val commonRecordSports =
    listOf(
        "run",
        "ride",
        "walk",
        "hike",
        "swim",
        "trail_run",
        "mountain_bike_ride",
        "gravel_ride",
        "e_bike_ride",
        "virtual_ride",
        "rowing",
        "canoeing",
    )

private val allRecordSports =
    listOf(
        "alpine_ski",
        "backcountry_ski",
        "badminton",
        "basketball",
        "canoeing",
        "cricket",
        "cross_country_ski",
        "crossfit",
        "dance",
        "e_bike_ride",
        "elliptical",
        "e_mountain_bike_ride",
        "golf",
        "gravel_ride",
        "handcycle",
        "high_intensity_interval_training",
        "hike",
        "ice_skate",
        "inline_skate",
        "kayaking",
        "kitesurf",
        "mountain_bike_ride",
        "padel",
        "physical_therapy",
        "pickleball",
        "pilates",
        "racquetball",
        "ride",
        "rock_climbing",
        "roller_ski",
        "rowing",
        "run",
        "sail",
        "skateboard",
        "snowboard",
        "snowshoe",
        "soccer",
        "squash",
        "stair_stepper",
        "stand_up_paddling",
        "surfing",
        "swim",
        "table_tennis",
        "tennis",
        "trail_run",
        "velomobile",
        "virtual_ride",
        "virtual_row",
        "virtual_run",
        "volleyball",
        "walk",
        "weight_training",
        "wheelchair",
        "windsurf",
        "workout",
        "yoga",
        "other",
    )

@Composable
fun ActivityTypePicker(
    selectedSport: String,
    enabled: Boolean,
    onSportChange: (String) -> Unit,
) {
    var open = remember { mutableStateOf(false) }
    KondisOutlinedButton(
        onClick = { open.value = true },
        enabled = enabled,
        modifier = Modifier.fillMaxWidth().height(52.dp),
        contentPadding = PaddingValues(horizontal = 16.dp),
    ) {
        Icon(sportIcon(selectedSport), contentDescription = null)
        Text(
            sportLabel(selectedSport),
            modifier = Modifier.weight(1f).padding(start = 12.dp),
            textAlign = TextAlign.Start,
        )
        Icon(Icons.Rounded.ExpandMore, contentDescription = tr("choose_activity_type"))
    }
    if (open.value) {
        ActivityTypeSheet(
            selectedSport = selectedSport,
            onDismiss = { open.value = false },
            onSelect = { sport ->
                onSportChange(sport)
                open.value = false
            },
        )
    }
}

@Composable
@OptIn(ExperimentalMaterial3Api::class)
private fun ActivityTypeSheet(
    selectedSport: String,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
) {
    var query = remember { mutableStateOf("") }
    val normalizedQuery = query.value.trim()
    val common =
        commonRecordSports.filter {
            normalizedQuery.isBlank() ||
                sportLabel(it).contains(normalizedQuery, ignoreCase = true)
        }
    val more =
        allRecordSports
            .filterNot(commonRecordSports::contains)
            .filter { normalizedQuery.isBlank() || sportLabel(it).contains(normalizedQuery, ignoreCase = true) }
            .sortedBy(::sportLabel)
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(tr("choose_sport"), style = MaterialTheme.typography.headlineSmall)
                    Text(tr("select_sport_to_record"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                IconButton(onClick = onDismiss) { Icon(Icons.Rounded.Close, contentDescription = tr("close")) }
            }
            OutlinedTextField(
                value = query.value,
                onValueChange = { query.value = it },
                modifier = Modifier.fillMaxWidth().padding(top = 16.dp),
                singleLine = true,
                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null) },
                placeholder = { Text(tr("search_sports")) },
            )
            LazyColumn(
                modifier = Modifier.fillMaxWidth(),
                contentPadding = PaddingValues(top = 16.dp, bottom = 32.dp),
            ) {
                if (common.isNotEmpty()) {
                    item {
                        Text(
                            tr("popular"),
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.padding(vertical = 8.dp),
                        )
                    }
                    items(
                        common,
                        key = { "popular-$it" },
                    ) { sport -> ActivityTypeRow(sport, selectedSport == sport, onSelect) }
                }
                if (more.isNotEmpty()) {
                    item {
                        Text(
                            tr("more_activities"),
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.padding(top = 20.dp, bottom = 8.dp),
                        )
                    }
                    items(
                        more,
                        key = { "more-$it" },
                    ) { sport -> ActivityTypeRow(sport, selectedSport == sport, onSelect) }
                }
                if (common.isEmpty() &&
                    more.isEmpty()
                ) {
                    item {
                        Text(
                            tr("no_sports_found"),
                            modifier = Modifier.padding(vertical = 24.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ActivityTypeRow(
    sport: String,
    selected: Boolean,
    onSelect: (String) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable { onSelect(sport) }.padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            sportIcon(sport),
            contentDescription = null,
            tint = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(28.dp),
        )
        Text(
            sportLabel(sport),
            modifier = Modifier.weight(1f).padding(start = 16.dp),
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
        )
        if (selected) {
            Icon(
                Icons.Rounded.Check,
                contentDescription = tr("selected"),
                tint = MaterialTheme.colorScheme.primary,
            )
        }
    }
}
