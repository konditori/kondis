package app.kondis.ui.detail

import android.graphics.Bitmap
import android.graphics.drawable.GradientDrawable
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.Map
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.data.ActivityVideoSource
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityImage
import app.kondis.model.ActivityUpdate
import app.kondis.model.Coordinates
import app.kondis.model.PhotoChanges
import app.kondis.model.Track
import app.kondis.model.UnitSystem
import app.kondis.model.displayName
import app.kondis.model.formatDateTime
import app.kondis.model.formatDistance
import app.kondis.model.formatDuration
import app.kondis.model.formatElevation
import app.kondis.model.formatPace
import app.kondis.model.formatSpeed
import app.kondis.model.photoChanges
import app.kondis.model.sportLabel
import app.kondis.strength.LoggedSets
import app.kondis.strength.WorkoutLifts
import app.kondis.strength.weightIn
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.ActionErrorText
import app.kondis.ui.components.ActivityImageSlide
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.InitialAvatar
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.LoadImage
import app.kondis.ui.components.MedalIcon
import app.kondis.ui.components.StatItem
import app.kondis.ui.components.StatStrip
import app.kondis.ui.components.StaticRoutePreview
import app.kondis.ui.components.TagChip
import app.kondis.ui.components.VideoPillOverlay
import app.kondis.ui.components.VideoUploadTiles
import app.kondis.ui.components.achievementColor
import app.kondis.ui.components.bestEffortLabel
import app.kondis.ui.components.sportIcon
import app.kondis.ui.i18n.tr
import app.kondis.ui.record.ActivityTypePicker
import app.kondis.ui.theme.Kondis
import app.kondis.ui.theme.KondisOrange
import org.osmdroid.config.Configuration
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.BoundingBox
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Marker
import org.osmdroid.views.overlay.Polyline

@Composable
fun ActivityDetailRoute(
    id: String,
    units: UnitSystem,
    onBack: () -> Unit,
    onMatchedRoutes: (String) -> Unit,
    onBestEfforts: (String, String) -> Unit,
    onDiscussion: (String) -> Unit,
    onDeleted: () -> Unit,
    viewModel: ActivityDetailViewModel = hiltViewModel(),
) {
    LaunchedEffect(id) { viewModel.load(id) }
    val state by viewModel.state.collectAsStateWithLifecycle()
    // The system photo picker: photos and videos when the server converts videos, else photos only.
    val mediaPicker =
        rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
            viewModel.uploadMedia(uris)
        }
    ActivityDetailScreen(
        state,
        units,
        onBack,
        onMatchedRoutes,
        onBestEfforts,
        onDiscussion,
        onDeleted,
        viewModel::update,
        viewModel::delete,
        viewModel::refresh,
        viewModel::setLiked,
        onAddImages = {
            val media =
                if (state.videosEnabled) {
                    ActivityResultContracts.PickVisualMedia.ImageAndVideo
                } else {
                    ActivityResultContracts.PickVisualMedia.ImageOnly
                }
            mediaPicker.launch(PickVisualMediaRequest(media))
        },
        onLoadImage = viewModel::loadImage,
        onDeletePhoto = viewModel::deletePhoto,
        onRemoveVideoUpload = viewModel::removeVideoUpload,
        onRetryPhotos = viewModel::retryPhotos,
        onVideoSource = viewModel::videoSource,
        onLoadRecordedTrack = viewModel::recordedTrack,
    )
}

@Composable
fun ActivityDetailScreen(
    state: DetailUiState,
    units: UnitSystem,
    onBack: () -> Unit,
    onMatchedRoutes: (String) -> Unit,
    onBestEfforts: (String, String) -> Unit,
    onDiscussion: (String) -> Unit,
    onDeleted: () -> Unit,
    onUpdate: (ActivityUpdate, PhotoChanges) -> Unit,
    onDelete: () -> Unit,
    onRefresh: () -> Unit,
    onLike: (Boolean) -> Unit,
    onAddImages: () -> Unit,
    onLoadImage: LoadImage,
    onDeletePhoto: (String) -> Unit = {},
    onRemoveVideoUpload: (String) -> Unit = {},
    onRetryPhotos: () -> Unit = {},
    onVideoSource: suspend (String) -> ActivityVideoSource? = { null },
    onLoadRecordedTrack: suspend () -> Track? = { null },
) {
    LaunchedEffect(state.deleted) {
        if (state.deleted) onDeleted()
    }
    // Until the detail is there, what the feed knows of the activity. What needs the detail waits for it.
    val complete = state.activity != null
    val activity = state.activity ?: remember(state.feedCopy) { state.feedCopy?.withoutDetail() }
    if (activity == null) {
        Column(
            modifier = Modifier.fillMaxSize().padding(20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            if (state.loading) CircularProgressIndicator()
            state.errorMessage?.let { LoadFailure(it, onRefresh) }
        }
        return
    }

    val queuedForSync = activity.id.startsWith("local-")
    var editing by remember(activity.id) { mutableStateOf(false) }
    var showDeleteDialog by remember(activity.id) { mutableStateOf(false) }
    var draftName by remember(activity.id) { mutableStateOf(activity.name.orEmpty()) }
    var draftDescription by remember(activity.id) { mutableStateOf(activity.description.orEmpty()) }
    var draftSport by remember(activity.id) { mutableStateOf(activity.sport) }
    var draftExcludeFromRankings by remember(activity.id) { mutableStateOf(activity.excludeFromRankings) }
    var draftTags by remember(activity.id) { mutableStateOf(activity.tags) }
    // The photos as the editor opened on them, and as the athlete has removed and reordered them since.
    var photosAtEdit by remember(activity.id) { mutableStateOf(activity.images) }
    var draftPhotos by remember(activity.id) { mutableStateOf(activity.images) }
    var editingPhotos by remember(activity.id) { mutableStateOf(false) }
    LaunchedEffect(state.saves) { editing = false }
    var descriptionExpanded by remember(activity.id) { mutableStateOf(false) }
    LazyColumn(
        modifier =
            Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.surface)
                .testTag("activity-detail-list"),
        contentPadding = PaddingValues(bottom = 32.dp),
    ) {
        item {
            DetailHeader(
                activity = activity,
                complete = complete,
                units = units,
                onBack = onBack,
                onLoadImage = onLoadImage,
                onEdit =
                    if (state.isOwner) {
                        {
                            draftName = activity.name.orEmpty()
                            draftDescription = activity.description.orEmpty()
                            draftSport = activity.sport
                            draftExcludeFromRankings = activity.excludeFromRankings
                            draftTags = activity.tags
                            photosAtEdit = activity.images
                            draftPhotos = activity.images
                            editing = true
                        }
                    } else {
                        null
                    },
                onAddImages = if (state.isOwner) onAddImages else null,
                addMediaLabel = tr(if (state.videosEnabled) "add_photos_and_videos" else "add_photos"),
                onDelete = if (state.isOwner) ({ showDeleteDialog = true }) else null,
                onDeletePhoto = if (state.isOwner) onDeletePhoto else null,
                onVideoSource = onVideoSource,
                onLoadRecordedTrack = onLoadRecordedTrack,
            )
        }
        if (queuedForSync) {
            item {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.CloudOff, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    Text(
                        tr("saved_waiting_to_sync"),
                        modifier = Modifier.padding(start = 10.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        if (state.uploadingPhotos || state.processingPhotoIds.isNotEmpty() || state.photoError != null) {
            item { PhotoUploadStatus(state) }
        }
        state.failedPhotos?.let { failed ->
            item { FailedPhotosMessage(failed, onRetryPhotos) }
        }
        if (state.isOwner && state.videoUploads.isNotEmpty()) {
            item {
                VideoUploadTiles(
                    uploads = state.videoUploads,
                    onRemove = onRemoveVideoUpload,
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                )
            }
        }
        state.mutationError?.takeUnless { editing }?.let { error ->
            item { ActionErrorText(error, Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) }
        }
        if (editing) {
            item {
                ActivityEditor(
                    name = draftName,
                    description = draftDescription,
                    sport = draftSport,
                    excludeFromRankings = draftExcludeFromRankings,
                    tags = draftTags,
                    photos = draftPhotos,
                    hadPhotos = photosAtEdit.isNotEmpty(),
                    onLoadImage = onLoadImage,
                    onEditPhotos = { editingPhotos = true },
                    saving = state.saving,
                    deleting = state.deleting,
                    error = state.mutationError,
                    onNameChange = { draftName = it },
                    onDescriptionChange = { draftDescription = it },
                    onSportChange = { draftSport = it },
                    onExcludeChange = { draftExcludeFromRankings = it },
                    onTagsChange = { draftTags = it },
                    onCancel = { editing = false },
                    onSave = {
                        // As they are now: a save that failed halfway may have removed or moved some already.
                        val known = photosAtEdit.map { it.id }.toSet()
                        val photos = activity.images.filter { it.id in known }
                        onUpdate(
                            ActivityUpdate(
                                name = draftName.trim().ifBlank { null },
                                description = draftDescription.trim().ifBlank { null },
                                sport = draftSport,
                                excludeFromRankings = draftExcludeFromRankings,
                                tags = draftTags,
                            ),
                            photoChanges(photos, draftPhotos.map { it.id }),
                        )
                    },
                    onDelete = { showDeleteDialog = true },
                )
            }
        }
        if (!queuedForSync) {
            item {
                ActivitySocialSection(
                    activity = activity,
                    onLike = { onLike(!activity.viewerLiked) },
                    onOpenDiscussion = { onDiscussion(activity.id) },
                )
            }
        }
        activity.description?.takeIf(String::isNotBlank)?.let { description ->
            item {
                SelectionContainer {
                    Text(
                        description,
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .clickable { descriptionExpanded = true }
                                .padding(horizontal = 20.dp, vertical = 20.dp),
                        style = MaterialTheme.typography.bodyLarge,
                        maxLines = if (descriptionExpanded) Int.MAX_VALUE else 10,
                        overflow = if (descriptionExpanded) TextOverflow.Clip else TextOverflow.Ellipsis,
                    )
                }
            }
        }
        activity.strength?.let { strength ->
            val blocks = state.strengthBlocks
            if (blocks != null) {
                item {
                    LoggedSets(blocks, strength, units, Modifier.padding(horizontal = 16.dp, vertical = 16.dp))
                }
            } else if ((state.strengthBlocksFailed || strength.workoutId == null) && strength.exercises.isNotEmpty()) {
                // Without the logged sets, every lift on the card's grid.
                item {
                    WorkoutLifts(
                        strength,
                        units,
                        Modifier.padding(top = 16.dp),
                        limit = Int.MAX_VALUE,
                        edgePadding = 20.dp,
                    )
                }
            }
        }
        if (activity.matchedRouteCount != null && activity.matchedRouteCount > 1) {
            item {
                RepeatedRouteCard(
                    count = activity.matchedRouteCount,
                    cycling = isCycling(activity.sport),
                    onClick = { onMatchedRoutes(activity.id) },
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                )
            }
        }
        activity.bestEfforts?.takeIf(List<*>::isNotEmpty)?.let { efforts ->
            val distanceEfforts = efforts.filterNot { it.type.startsWith("power_") }
            val powerEfforts = efforts.filter { it.type.startsWith("power_") }
            item {
                SectionTitle(eyebrow = null, title = tr("best_efforts"))
            }
            if (distanceEfforts.isNotEmpty()) {
                item {
                    BoxWithConstraints(Modifier.fillMaxWidth()) {
                        BestEffortsTable(
                            efforts = distanceEfforts,
                            cycling = isCycling(activity.sport),
                            units = units,
                            excludedFromRankings = activity.excludeFromRankings,
                            onEffortClick = { effort ->
                                onBestEfforts(if (isCycling(activity.sport)) "ride" else "run", effort.type)
                            },
                            compact = maxWidth < 500.dp,
                            modifier = Modifier.padding(horizontal = 16.dp),
                        )
                    }
                }
            }
            if (powerEfforts.isNotEmpty()) {
                item {
                    PowerBestEffortsTable(
                        efforts = powerEfforts,
                        excludedFromRankings = activity.excludeFromRankings,
                        units = units,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }
        }
        if (!isCycling(activity.sport)) {
            activity.analysis?.splits?.takeIf(List<*>::isNotEmpty)?.let { splits ->
                item { SectionTitle(eyebrow = null, title = tr("splits")) }
                item {
                    SplitsTable(
                        splits = splits,
                        cycling = false,
                        units = units,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }
        }
        if (!complete) {
            item {
                Column(
                    Modifier.fillMaxWidth().padding(24.dp).testTag("activity-detail-pending"),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    state.errorMessage?.let { LoadFailure(it, onRefresh) } ?: CircularProgressIndicator()
                }
            }
        }
    }
    if (editingPhotos) {
        PhotoOrderEditor(
            photos = draftPhotos,
            onLoadImage = onLoadImage,
            onDone = { photos ->
                draftPhotos = photos
                editingPhotos = false
            },
            onDismiss = { editingPhotos = false },
        )
    }
    if (showDeleteDialog) {
        AlertDialog(
            modifier =
                Modifier
                    .semantics { testTagsAsResourceId = true }
                    .testTag("delete-activity-dialog"),
            onDismissRequest = { if (!state.deleting) showDeleteDialog = false },
            title = { Text(tr("delete_activity")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(tr("delete_activity_confirmation"))
                    state.mutationError?.takeIf { it.key == DELETE_FAILED }?.let { ActionErrorText(it) }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = onDelete,
                    enabled = !state.deleting,
                    modifier = Modifier.testTag("delete-activity-confirm"),
                ) {
                    Text(
                        if (state.deleting) tr("deleting") else tr("common_delete"),
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            },
            dismissButton = {
                TextButton(
                    onClick = { showDeleteDialog = false },
                    enabled = !state.deleting,
                ) { Text(tr("common_cancel")) }
            },
        )
    }
}

@Composable
private fun LoadFailure(
    message: String,
    onRetry: () -> Unit,
) {
    Icon(Icons.Rounded.CloudOff, contentDescription = null, tint = MaterialTheme.colorScheme.error)
    Text(message, modifier = Modifier.padding(top = 12.dp), color = MaterialTheme.colorScheme.error)
    TextButton(onClick = onRetry) { Text(tr("try_again")) }
}

@Composable
private fun RepeatedRouteCard(
    count: Int,
    cycling: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.fillMaxWidth().clickable(onClick = onClick),
    ) {
        Row(Modifier.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(
                Icons.Rounded.Map,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(34.dp),
            )
            Column(Modifier.weight(1f).padding(horizontal = 14.dp)) {
                Text(
                    tr(if (count == 1) "activity_on_route" else "activities_on_route", count),
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    tr("compare_matched_efforts"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
        }
    }
}

@Composable
fun SectionTitle(
    eyebrow: String?,
    title: String,
) {
    Column(Modifier.padding(start = 20.dp, top = 30.dp, end = 20.dp, bottom = 12.dp)) {
        eyebrow?.takeIf(String::isNotBlank)?.let {
            Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
        }
        Text(title, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun SplitsTable(
    splits: List<app.kondis.model.ActivitySplit>,
    cycling: Boolean,
    units: UnitSystem,
    modifier: Modifier = Modifier,
) {
    val hasHeartRate = splits.any { it.avgHr != null }
    DetailTable(modifier) {
        TableHeader {
            TableCell(tr("kilometre_abbreviation"), .85f, bold = true)
            TableCell(if (cycling) tr("speed") else tr("pace"), 1.35f, bold = true)
            if (hasHeartRate) TableCell("HR", .8f, bold = true)
            TableCell(tr("elevation_short"), .85f, bold = true)
        }
        splits.forEachIndexed { index, split ->
            TableRow {
                val label =
                    if (index == splits.lastIndex &&
                        split.distance < 995
                    ) {
                        "%.2f".format(split.distance / 1000)
                    } else {
                        "${index + 1}"
                    }
                TableCell(label, .85f, bold = true)
                TableCell(splitRate(split.distance, split.elapsedTime, units, cycling), 1.35f)
                if (hasHeartRate) TableCell(split.avgHr?.toString() ?: "—", .8f)
                TableCell(formatElevation(split.elevationChange, units), .85f)
            }
        }
    }
}

@Composable
private fun BestEffortsTable(
    efforts: List<app.kondis.model.BestEffort>,
    cycling: Boolean,
    units: UnitSystem,
    excludedFromRankings: Boolean,
    onEffortClick: (app.kondis.model.BestEffort) -> Unit,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
) {
    val hasHeartRate = efforts.any { it.avgHr != null }
    DetailTable(modifier) {
        efforts.forEach { effort ->
            val achievement = if (excludedFromRankings) null else achievement(effort)
            Column(
                Modifier
                    .fillMaxWidth()
                    .clickable { onEffortClick(effort) },
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    Box(
                        Modifier.width(42.dp).height(38.dp),
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        if (achievement != null) {
                            MedalIcon(
                                tint = rankColor(achievement),
                                modifier = Modifier.size(width = 34.dp, height = 38.dp),
                            )
                        } else if (!excludedFromRankings && efforts.any { achievement(it) != null }) {
                            Spacer(Modifier.width(34.dp))
                        }
                    }
                    Column(Modifier.weight(1f).padding(start = 8.dp)) {
                        Text(bestEffortLabel(effort.type), fontWeight = FontWeight.Bold)
                        Row(
                            Modifier.fillMaxWidth().padding(top = 3.dp),
                            horizontalArrangement = Arrangement.spacedBy(18.dp),
                        ) {
                            when (effort.type) {
                                // Ride records hold a distance or an elevation, not a pace over a set distance.
                                "longest_ride" -> {
                                    Text(formatDistance(effort.value, units))
                                }

                                "elevation_gain" -> {
                                    Text(formatElevation(effort.value, units))
                                }

                                "biggest_climb" -> {
                                    Text(formatElevation(effort.value, units))
                                    Text(
                                        tr("effort_climb_duration", formatDuration(effort.elapsedTime)),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }

                                else -> {
                                    Text(formatDuration(effort.elapsedTime))
                                    Text(
                                        if (cycling) {
                                            formatSpeed(effort.distance / effort.elapsedTime, units)
                                        } else {
                                            formatPace(effort.distance / effort.elapsedTime, units)
                                        },
                                    )
                                    if (!compact) Text(formatElevation(effort.elevationChange, units))
                                    if (hasHeartRate) Text(effort.avgHr?.let { "$it bpm" } ?: "—")
                                }
                            }
                        }
                        achievement?.let {
                            Text(
                                achievementText(effort),
                                modifier = Modifier.padding(top = 2.dp),
                                style = MaterialTheme.typography.bodyLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PowerBestEffortsTable(
    efforts: List<app.kondis.model.BestEffort>,
    excludedFromRankings: Boolean,
    units: UnitSystem,
    modifier: Modifier = Modifier,
) {
    DetailTable(modifier) {
        TableHeader {
            TableCell("", .35f, bold = true)
            TableCell(tr("time"), 1f, bold = true)
            TableCell(tr("power"), 1.2f, bold = true)
            TableCell(tr("elevation_short"), .9f, bold = true)
        }
        efforts.forEach { effort ->
            val rank = if (excludedFromRankings) null else achievement(effort)
            TableRow(onClick = {}) {
                if (rank != null) {
                    MedalIcon(
                        tint = rankColor(rank),
                        modifier = Modifier.size(width = 34.dp, height = 38.dp),
                    )
                } else {
                    Spacer(Modifier.width(34.dp))
                }
                TableCell(powerEffortDuration(effort.type), 1f)
                TableCell("${effort.value.toInt()} W", 1.2f)
                TableCell(formatElevation(effort.elevationChange, units), .9f)
            }
        }
    }
}

@Composable
private fun DetailTable(
    modifier: Modifier = Modifier,
    content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit,
) {
    Column(
        modifier = modifier.fillMaxWidth(),
        content = content,
    )
}

@Composable
private fun TableHeader(content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp), content = content)
}

@Composable
private fun TableRow(
    onClick: (() -> Unit)? = null,
    content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit,
) {
    HorizontalDivider()
    Row(
        Modifier
            .fillMaxWidth()
            .then(onClick?.let { Modifier.clickable(onClick = it) } ?: Modifier)
            .padding(horizontal = 16.dp, vertical = 15.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.TableCell(
    value: String,
    weight: Float,
    bold: Boolean = false,
) {
    Text(
        value,
        Modifier.weight(weight),
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
    )
}

private fun isCycling(sport: String) = sport.contains("ride") || sport.contains("bike")

private fun splitRate(
    distance: Double,
    elapsedTime: Double,
    units: UnitSystem,
    cycling: Boolean,
): String = if (cycling) formatSpeed(distance / elapsedTime, units) else formatPace(distance / elapsedTime, units)

@Composable
private fun powerEffortDuration(type: String): String {
    val match = Regex("^power_(\\d+)([smh])$").matchEntire(type) ?: return bestEffortLabel(type)
    val (amount, unit) = match.destructured
    val key =
        when (unit) {
            "h" -> "power_duration_hours"
            "m" -> "power_duration_minutes"
            else -> "power_duration_seconds"
        }
    return tr(key, amount)
}

private fun achievement(effort: app.kondis.model.BestEffort): Int? =
    when {
        effort.overallRank in 1..3 -> effort.overallRank
        effort.yearRank in 1..3 -> effort.yearRank
        else -> null
    }

private fun achievementText(effort: app.kondis.model.BestEffort): String =
    when {
        effort.overallRank == 1 -> "New best of all time"
        effort.overallRank == 2 -> "New 2nd best of all time"
        effort.overallRank == 3 -> "New 3rd best of all time"
        effort.yearRank == 1 -> "New best of ${effort.year}"
        effort.yearRank == 2 -> "New 2nd best of ${effort.year}"
        else -> "New 3rd best of ${effort.year}"
    }

@Composable
@ReadOnlyComposable
private fun rankColor(rank: Int): Color = achievementColor(rank.coerceIn(1, 3))

@Composable
private fun DetailHeader(
    activity: ActivityDetail,
    /** False for the feed's copy, which cannot be changed. */
    complete: Boolean,
    units: UnitSystem,
    onBack: () -> Unit,
    onLoadImage: LoadImage,
    onEdit: (() -> Unit)?,
    onAddImages: (() -> Unit)?,
    addMediaLabel: String,
    onDelete: (() -> Unit)?,
    onDeletePhoto: ((String) -> Unit)?,
    onVideoSource: suspend (String) -> ActivityVideoSource?,
    onLoadRecordedTrack: suspend () -> Track?,
) {
    val hasMap =
        activity.track
            ?.coordinates
            ?.size
            ?.let { it > 1 } == true
    // Without a route, a strength workout say, the map shows where the activity was done.
    val pin = activity.location?.takeUnless { hasMap }
    val hasHeaderMap = hasMap || pin != null
    val firstImage = activity.images.firstOrNull()
    val firstImagePath = firstImage?.preview ?: firstImage?.original ?: firstImage?.thumbnail
    val firstImagePixels = with(LocalDensity.current) { HEADER_PHOTO_SIZE.roundToPx() }
    val firstImageBitmap by produceState<Bitmap?>(initialValue = null, firstImagePath, firstImagePixels) {
        val size = IntSize(firstImagePixels, firstImagePixels)
        value = firstImagePath?.let { runCatching { onLoadImage(it, size) }.getOrNull() }
    }
    val athleteAvatarPath = activity.athlete?.avatarUrl
    val athleteAvatarBitmap by produceState<Bitmap?>(initialValue = null, key1 = athleteAvatarPath) {
        value = athleteAvatarPath?.let { runCatching { onLoadImage(it, null) }.getOrNull() }
    }
    // The page the photo viewer opens on, or null while it is closed.
    var photoViewerPage by remember(activity.id) { mutableStateOf<Int?>(null) }
    var showMenu by remember(activity.id) { mutableStateOf(false) }
    val hasMenu = onAddImages != null || onEdit != null || onDelete != null
    var showMap by remember(activity.id) { mutableStateOf(false) }
    // The track with every point, once the map one can zoom in on has loaded it.
    var recordedTrack by remember(activity.track) { mutableStateOf<Track?>(null) }

    Column {
        if (hasHeaderMap) {
            Box(Modifier.fillMaxWidth().height(if (hasMap) 360.dp else 240.dp)) {
                if (pin != null) {
                    StaticRoutePreview(
                        track = NO_TRACK,
                        modifier = Modifier.fillMaxSize().clickable { showMap = true },
                        currentLocation = listOf(pin.longitude, pin.latitude),
                        maxZoom = PIN_ZOOM,
                        contentDescription = tr("activity_location_map"),
                    )
                } else if (activity.track != null) {
                    StaticRoutePreview(
                        track = activity.track,
                        modifier = Modifier.fillMaxSize().clickable { showMap = true },
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth().padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(
                        onClick = onBack,
                        modifier =
                            Modifier.background(
                                MaterialTheme.colorScheme.scrim.copy(alpha = 0.75f),
                                CircleShape,
                            ),
                    ) {
                        Icon(
                            Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = tr("back"),
                            tint = Color.White,
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    if (hasMenu) {
                        Box {
                            IconButton(
                                onClick = { showMenu = true },
                                modifier =
                                    Modifier
                                        .background(
                                            MaterialTheme.colorScheme.scrim.copy(alpha = 0.75f),
                                            CircleShape,
                                        ).testTag("activity-more-options"),
                            ) {
                                Icon(
                                    Icons.Rounded.MoreVert,
                                    contentDescription = tr("more_options"),
                                    tint = Color.White,
                                )
                            }
                            DropdownMenu(expanded = showMenu, onDismissRequest = { showMenu = false }) {
                                onAddImages?.let { addImages ->
                                    DropdownMenuItem(
                                        text = { Text(addMediaLabel) },
                                        onClick = {
                                            showMenu = false
                                            addImages()
                                        },
                                    )
                                }
                                onEdit?.let { edit ->
                                    DropdownMenuItem(
                                        text = { Text(tr("edit")) },
                                        modifier = Modifier.testTag("activity-edit"),
                                        onClick = {
                                            showMenu = false
                                            edit()
                                        },
                                    )
                                }
                                onDelete?.let { delete ->
                                    DropdownMenuItem(
                                        text = { Text(tr("common_delete")) },
                                        onClick = {
                                            showMenu = false
                                            delete()
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
                if (firstImage != null) {
                    val openActivityPhotos = tr("open_activity_photos")
                    Box(
                        modifier =
                            Modifier
                                .align(Alignment.BottomStart)
                                .padding(14.dp)
                                .size(HEADER_PHOTO_SIZE)
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { photoViewerPage = 0 }
                                .semantics { contentDescription = openActivityPhotos },
                    ) {
                        firstImageBitmap?.let {
                            Image(
                                bitmap = it.asImageBitmap(),
                                contentDescription = tr("open_activity_photos"),
                                modifier = Modifier.fillMaxSize(),
                                contentScale = ContentScale.Crop,
                            )
                        }
                        VideoPillOverlay(firstImage, Modifier.align(Alignment.BottomStart), compact = true)
                        if (activity.images.size > 1) {
                            Text(
                                text = "+${activity.images.size - 1}",
                                modifier =
                                    Modifier
                                        .align(Alignment.BottomEnd)
                                        .background(MaterialTheme.colorScheme.scrim.copy(alpha = 0.75f))
                                        .padding(horizontal = 5.dp, vertical = 2.dp),
                                color = MaterialTheme.colorScheme.onPrimary,
                                style = MaterialTheme.typography.labelSmall,
                            )
                        }
                    }
                }
            }
        }
        Surface(color = MaterialTheme.colorScheme.surface) {
            Column(
                Modifier.padding(start = 8.dp, top = if (hasHeaderMap) 18.dp else 8.dp, end = 20.dp, bottom = 20.dp),
            ) {
                if (!hasHeaderMap) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = onBack) {
                            Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = tr("back"))
                        }
                        Spacer(Modifier.weight(1f))
                        if (hasMenu) {
                            Box {
                                IconButton(
                                    onClick = { showMenu = true },
                                    modifier = Modifier.testTag("activity-more-options"),
                                ) {
                                    Icon(Icons.Rounded.MoreVert, contentDescription = tr("more_options"))
                                }
                                DropdownMenu(expanded = showMenu, onDismissRequest = { showMenu = false }) {
                                    onAddImages?.let { addImages ->
                                        DropdownMenuItem(
                                            text = { Text(addMediaLabel) },
                                            onClick = {
                                                showMenu = false
                                                addImages()
                                            },
                                        )
                                    }
                                    onEdit?.let { edit ->
                                        DropdownMenuItem(
                                            text = { Text(tr("edit")) },
                                            modifier = Modifier.testTag("activity-edit"),
                                            onClick = {
                                                showMenu = false
                                                edit()
                                            },
                                        )
                                    }
                                    onDelete?.let { delete ->
                                        DropdownMenuItem(
                                            text = { Text(tr("common_delete")) },
                                            onClick = {
                                                showMenu = false
                                                delete()
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                Row(
                    modifier = Modifier.padding(start = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    athleteAvatarBitmap?.let {
                        Image(
                            bitmap = it.asImageBitmap(),
                            contentDescription = activity.athlete?.name,
                            modifier = Modifier.size(44.dp).clip(CircleShape),
                            contentScale = ContentScale.Crop,
                        )
                    } ?: InitialAvatar(activity.athlete?.name ?: activity.summary().displayName())
                    Column {
                        activity.athlete?.name?.takeIf(String::isNotBlank)?.let { athleteName ->
                            Text(athleteName, style = MaterialTheme.typography.titleSmall)
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                formatDateTime(activity.startedAt),
                                style = MaterialTheme.typography.bodySmall,
                                color = Kondis.colors.textMuted,
                            )
                            Icon(
                                sportIcon(activity.sport),
                                contentDescription = sportLabel(activity.sport),
                                modifier = Modifier.padding(start = 6.dp).size(15.dp),
                                tint = Kondis.colors.textMuted,
                            )
                        }
                    }
                }
                Text(
                    activity.summary().displayName(),
                    modifier = Modifier.padding(start = 12.dp, top = 16.dp),
                    style = MaterialTheme.typography.headlineMedium,
                )
                if (activity.tags.isNotEmpty()) {
                    FlowRow(
                        modifier = Modifier.padding(start = 12.dp, top = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        activity.tags.forEach { tag ->
                            TagChip(tag.replace('_', ' ').replaceFirstChar { it.titlecase() })
                        }
                    }
                }
                // Without a map there is no corner for the first photo, so the photos follow the title.
                if (!hasMap && activity.images.isNotEmpty()) {
                    ActivityPhotoStrip(
                        images = activity.images,
                        onLoadImage = onLoadImage,
                        onOpen = { photoViewerPage = it },
                        modifier = Modifier.padding(top = 16.dp),
                    )
                }
            }
        }
        val metrics = activity.metrics
        val isRun = activity.sport.contains("run")
        Column(Modifier.fillMaxWidth().background(Kondis.colors.surface)) {
            Hairline()
            StatStrip(
                activity.strength?.let { strength ->
                    listOf(
                        StatItem(tr("strength_duration"), formatDuration(strength.durationSeconds.toDouble())),
                        StatItem(tr("strength_sets"), strength.sets.toString()),
                        StatItem(
                            tr("strength_volume"),
                            weightIn(
                                strength.volumeKg,
                                strength.weightUnit ?: units.weightUnit,
                            ),
                        ),
                    )
                } ?: listOf(
                    StatItem(tr("distance"), formatDistance(metrics?.distance, units)),
                    if (isRun) {
                        StatItem(tr("pace"), formatPace(metrics?.avgSpeed, units))
                    } else {
                        StatItem(tr("average_speed"), formatSpeed(metrics?.avgSpeed, units))
                    },
                    StatItem(tr("moving_time"), formatDuration(metrics?.movingTime ?: metrics?.elapsedTime)),
                ),
                valueSize = 22.dp,
                horizontalPadding = 14.dp,
                edgePadding = 20.dp,
            )
            Hairline()
            if (activity.strength == null) {
                StatStrip(
                    listOf(
                        StatItem(tr("elevation"), formatElevation(metrics?.elevationGain, units)),
                        StatItem(tr("average_heart_rate"), metrics?.avgHr?.let { "$it bpm" } ?: "—"),
                        StatItem(tr("calories"), metrics?.calories?.let { "${it.toInt()} kcal" } ?: "—"),
                    ),
                    valueSize = 22.dp,
                    horizontalPadding = 14.dp,
                    edgePadding = 20.dp,
                )
            }
            Hairline()
        }
        if (showMap) {
            LaunchedEffect(activity.track, complete) {
                if (complete && hasMap && recordedTrack == null) recordedTrack = onLoadRecordedTrack()
            }
            ActivityMapViewer(
                track = (recordedTrack ?: activity.track).takeIf { hasMap },
                pin = pin,
                onDismiss = { showMap = false },
            )
        }
        photoViewerPage?.let { page ->
            ActivityPhotoViewer(
                activity = activity,
                initialPage = page,
                onLoadImage = onLoadImage,
                onDismiss = { photoViewerPage = null },
                onDeletePhoto = onDeletePhoto,
                onVideoSource = onVideoSource,
            )
        }
    }
}

/** Photos on their way to the activity, or why they did not arrive. */
@Composable
private fun PhotoUploadStatus(state: DetailUiState) {
    val error = state.photoError
    val modifier =
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 12.dp)
            .testTag("activity-photo-status")
    if (error != null) {
        Column(modifier) {
            Text(
                tr(
                    when (error) {
                        PhotoError.NotProcessed -> "photos_not_processed"
                        is PhotoError.DeleteFailed -> "could_not_delete_photo"
                        else -> "could_not_upload_photos"
                    },
                ),
                color = MaterialTheme.colorScheme.error,
            )
            val detail =
                when (error) {
                    is PhotoError.UploadFailed -> tr("error_reason", error.reason)
                    is PhotoError.DeleteFailed -> tr("error_reason", error.reason)
                    is PhotoError.Blocked -> error.ray?.let { tr("photo_blocked_ray", it) } ?: tr("photo_blocked")
                    PhotoError.NotProcessed -> null
                }
            detail?.let {
                Text(
                    it,
                    modifier = Modifier.padding(top = 2.dp).testTag("activity-photo-error-detail"),
                    style = MaterialTheme.typography.bodySmall,
                    color = Kondis.colors.textMuted,
                )
            }
        }
        return
    }
    Row(modifier = modifier, verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
        Text(
            if (state.uploadingPhotos) tr("uploading_photos") else tr("processing_photos"),
            modifier = Modifier.padding(start = 10.dp),
            color = Kondis.colors.textMuted,
        )
    }
}

/** The activity's photos in a row of thumbnails; a tap opens the viewer on that photo. */
@Composable
private fun ActivityPhotoStrip(
    images: List<ActivityImage>,
    onLoadImage: LoadImage,
    onOpen: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val photos = tr("activity_photos")
    LazyRow(
        modifier =
            modifier
                .fillMaxWidth()
                .semantics { contentDescription = photos }
                .testTag("activity-photo-strip"),
        contentPadding = PaddingValues(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        itemsIndexed(images, key = { _, image -> image.id }) { index, image ->
            val path = image.thumbnail ?: image.preview ?: image.original
            val bitmap by produceState<Bitmap?>(initialValue = null, key1 = path) {
                value = path?.let { runCatching { onLoadImage(it, null) }.getOrNull() }
            }
            val description = tr(if (image.isVideo) "video_of" else "photo_of", index + 1, images.size)
            Box(
                modifier =
                    Modifier
                        .size(96.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(MaterialTheme.colorScheme.surfaceVariant)
                        .clickable { onOpen(index) }
                        .semantics { contentDescription = description },
            ) {
                bitmap?.let {
                    Image(
                        bitmap = it.asImageBitmap(),
                        contentDescription = null,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                    )
                }
                VideoPillOverlay(image, Modifier.align(Alignment.BottomStart), compact = true)
            }
        }
    }
}

@Composable
private fun ActivityPhotoViewer(
    activity: ActivityDetail,
    initialPage: Int,
    onLoadImage: LoadImage,
    onDismiss: () -> Unit,
    onDeletePhoto: ((String) -> Unit)?,
    onVideoSource: suspend (String) -> ActivityVideoSource?,
) {
    val returnToActivity = tr("return_to_activity")
    // The photo the athlete asked to delete, until they confirm or think better of it.
    var confirmingDelete by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(activity.images.isEmpty()) {
        if (activity.images.isEmpty()) onDismiss()
    }
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val pagerState =
            rememberPagerState(
                initialPage = initialPage.coerceIn(0, (activity.images.size - 1).coerceAtLeast(0)),
                pageCount = { activity.images.size },
            )
        val track = activity.track?.takeIf { it.coordinates.size > 1 }
        // The first photo has the connection to itself. Those next to it load after it, before a swipe asks for them.
        var firstLoaded by remember { mutableStateOf(false) }
        val loadImage: LoadImage = { path, size -> onLoadImage(path, size).also { firstLoaded = true } }

        Box(
            modifier = Modifier.fillMaxSize().background(Color.Black),
        ) {
            HorizontalPager(
                state = pagerState,
                modifier = Modifier.fillMaxSize().padding(top = 60.dp, bottom = 76.dp),
                pageSpacing = 16.dp,
                beyondViewportPageCount = if (firstLoaded) 1 else 0,
            ) { page ->
                val image = activity.images[page]
                val photoDescription = tr(if (image.isVideo) "video_of" else "photo_of", page + 1, activity.images.size)
                if (image.isVideo) {
                    ActivityVideoPage(
                        image = image,
                        // Settled, so a swipe that is still moving pauses the video it leaves.
                        active = pagerState.settledPage == page,
                        onLoadImage = loadImage,
                        onVideoSource = onVideoSource,
                        modifier =
                            Modifier
                                .fillMaxSize()
                                .semantics { contentDescription = photoDescription },
                    )
                } else {
                    ActivityImageSlide(
                        image = image,
                        onLoadImage = loadImage,
                        modifier =
                            Modifier
                                .fillMaxSize()
                                .semantics { contentDescription = photoDescription },
                        contentScale = ContentScale.Fit,
                        roundedCorners = false,
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ViewerIconButton(onClick = onDismiss, contentDescription = tr("close_photos")) {
                    Icon(Icons.Rounded.Close, contentDescription = null)
                }
                Spacer(Modifier.weight(1f))
                if (onDeletePhoto != null) {
                    val current = activity.images.getOrNull(pagerState.currentPage)
                    ViewerIconButton(
                        onClick = { confirmingDelete = current?.id },
                        contentDescription = tr(if (current?.isVideo == true) "delete_video" else "delete_photo"),
                    ) {
                        Icon(Icons.Outlined.Delete, contentDescription = null, tint = Color.White)
                    }
                }
            }
            confirmingDelete?.let { imageId ->
                val video = activity.images.firstOrNull { it.id == imageId }?.isVideo == true
                AlertDialog(
                    onDismissRequest = { confirmingDelete = null },
                    title = { Text(tr(if (video) "delete_video" else "delete_photo")) },
                    text = { Text(tr(if (video) "delete_video_confirmation" else "delete_photo_confirmation")) },
                    confirmButton = {
                        TextButton(
                            onClick = {
                                confirmingDelete = null
                                onDeletePhoto?.invoke(imageId)
                            },
                            modifier = Modifier.testTag("delete-photo-confirm"),
                        ) { Text(tr("common_delete"), color = MaterialTheme.colorScheme.error) }
                    },
                    dismissButton = {
                        TextButton(onClick = { confirmingDelete = null }) { Text(tr("common_cancel")) }
                    },
                )
            }

            // On a video the player's own controls take the bottom edge, where this would cover the time.
            val onVideo = activity.images.getOrNull(pagerState.currentPage)?.isVideo == true
            if (track != null && !onVideo) {
                Box(
                    modifier =
                        Modifier
                            .align(Alignment.BottomStart)
                            .navigationBarsPadding()
                            .padding(start = 18.dp, bottom = 18.dp),
                ) {
                    Box(
                        modifier =
                            Modifier
                                .size(86.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(Color.Black)
                                .clickable(onClick = onDismiss)
                                .semantics { contentDescription = returnToActivity },
                    ) {
                        StaticRoutePreview(
                            track = track,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
            }

            if (activity.images.size > 1) {
                Row(
                    modifier =
                        Modifier
                            .align(Alignment.BottomCenter)
                            .navigationBarsPadding()
                            .padding(bottom = 18.dp),
                    horizontalArrangement = Arrangement.Center,
                ) {
                    repeat(activity.images.size) { page ->
                        Surface(
                            modifier =
                                Modifier
                                    .padding(horizontal = 3.dp)
                                    .size(if (page == pagerState.currentPage) 18.dp else 6.dp, 6.dp),
                            shape = RoundedCornerShape(3.dp),
                            color =
                                if (page == pagerState.currentPage) {
                                    MaterialTheme.colorScheme.primary
                                } else {
                                    Color.White
                                        .copy(alpha = 0.45f)
                                },
                        ) {}
                    }
                }
            }
        }
    }
}

@Composable
private fun ActivityMapViewer(
    track: Track?,
    pin: Coordinates?,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val route =
        remember(track) {
            track?.coordinates.orEmpty().mapNotNull { coordinate ->
                coordinate.takeIf { it.size >= 2 }?.let { GeoPoint(it[1], it[0]) }
            }
        }
    val pinPoint = remember(pin) { pin?.let { GeoPoint(it.latitude, it.longitude) } }
    val pinDescription = tr("activity_location_map")
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            AndroidView(
                factory = {
                    Configuration.getInstance().userAgentValue = context.packageName
                    MapView(context).apply {
                        setTileSource(TileSourceFactory.MAPNIK)
                        setMaxZoomLevel(TileSourceFactory.MAPNIK.maximumZoomLevel.toDouble())
                        setTilesScaledToDpi(false)
                        setMultiTouchControls(true)
                        if (route.isNotEmpty()) {
                            overlays +=
                                Polyline().apply {
                                    setPoints(route)
                                    outlinePaint.color = app.kondis.ui.components.ROUTE_COLOR
                                    outlinePaint.strokeWidth = 9f
                                }
                            post {
                                if (route.size == 1) {
                                    controller.setZoom(17.0)
                                    controller.setCenter(route.first())
                                } else {
                                    zoomToBoundingBox(BoundingBox.fromGeoPointsSafe(route), false, 96)
                                }
                            }
                        } else if (pinPoint != null) {
                            overlays +=
                                Marker(this).apply {
                                    position = pinPoint
                                    icon = pinDrawable(resources.displayMetrics.density)
                                    setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_CENTER)
                                    setInfoWindow(null)
                                    title = pinDescription
                                }
                            controller.setZoom(PIN_ZOOM.toDouble())
                            controller.setCenter(pinPoint)
                        }
                    }
                },
                update = { map ->
                    // The track with every point comes while the map is open. The map stays where it was moved to.
                    map.overlays.filterIsInstance<Polyline>().forEach { it.setPoints(route) }
                    map.invalidate()
                },
                modifier = Modifier.fillMaxSize(),
            )
            IconButton(
                onClick = onDismiss,
                modifier =
                    Modifier
                        .statusBarsPadding()
                        .padding(12.dp)
                        .background(MaterialTheme.colorScheme.scrim.copy(alpha = 0.75f), CircleShape),
            ) {
                Icon(
                    Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = tr("back_to_activity"),
                    tint = Color.White,
                )
            }
        }
    }
}

/** The map's dot for where an activity was done, as the static map draws it: the route colour, ringed white. */
private fun pinDrawable(density: Float) =
    GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(app.kondis.ui.components.ROUTE_COLOR)
        setStroke((3 * density).toInt(), android.graphics.Color.WHITE)
        setSize((20 * density).toInt(), (20 * density).toInt())
    }

/** A pin's map: close enough to tell the block, far enough to see the neighbourhood. */
private const val PIN_ZOOM = 15

/** The activity's first photo, on the header map. */
private val HEADER_PHOTO_SIZE = 76.dp

private val NO_TRACK = Track("LineString", emptyList())

@Composable
private fun ViewerIconButton(
    onClick: () -> Unit,
    contentDescription: String,
    content: @Composable () -> Unit,
) {
    IconButton(
        onClick = onClick,
        modifier =
            Modifier
                .background(
                    Color.Black
                        .copy(alpha = 0.78f),
                    CircleShape,
                ).semantics { this.contentDescription = contentDescription },
    ) {
        content()
    }
}

@Composable
private fun ActivityEditor(
    name: String,
    description: String,
    sport: String,
    excludeFromRankings: Boolean,
    tags: List<String>,
    photos: List<ActivityImage>,
    hadPhotos: Boolean,
    onLoadImage: LoadImage,
    onEditPhotos: () -> Unit,
    saving: Boolean,
    deleting: Boolean,
    error: ActionError?,
    onNameChange: (String) -> Unit,
    onDescriptionChange: (String) -> Unit,
    onSportChange: (String) -> Unit,
    onExcludeChange: (Boolean) -> Unit,
    onTagsChange: (List<String>) -> Unit,
    onCancel: () -> Unit,
    onSave: () -> Unit,
    onDelete: () -> Unit,
) {
    val deleteActivityDescription = tr("delete_activity")
    Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("activity-editor")) {
        Text(tr("edit_activity"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        OutlinedTextField(
            value = name,
            onValueChange = onNameChange,
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
            label = { Text(tr("name")) },
            placeholder = { Text(tr("activity_name")) },
            singleLine = true,
            enabled = !saving && !deleting,
        )
        ActivityTypePicker(
            selectedSport = sport,
            enabled = !saving && !deleting,
            onSportChange = onSportChange,
        )
        OutlinedTextField(
            value = description,
            onValueChange = onDescriptionChange,
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
            label = { Text(tr("description")) },
            placeholder = { Text(tr("add_description")) },
            minLines = 3,
            enabled = !saving && !deleting,
        )
        if (hadPhotos) {
            EditorPhotos(
                photos = photos,
                hadPhotos = true,
                enabled = !saving && !deleting,
                onLoadImage = onLoadImage,
                onEdit = onEditPhotos,
                modifier = Modifier.padding(top = 16.dp),
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 4.dp)) {
            Checkbox(checked = excludeFromRankings, onCheckedChange = onExcludeChange, enabled = !saving && !deleting)
            Text(tr("exclude_from_rankings"))
        }
        Text(tr("tags"), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.fillMaxWidth().testTag("activity-editor-tags"),
        ) {
            listOf(
                "race" to tr("race"),
                "commute" to tr("commute"),
                "workout" to tr("workout"),
                "recovery" to tr("recovery"),
                "with_kid" to tr("with_kid"),
                "with_pet" to tr("with_pet"),
                "competition" to tr("competition"),
                "for_a_cause" to tr("for_a_cause"),
            ).forEach { (tag, label) ->
                FilterChip(
                    selected = tag in tags,
                    onClick = { onTagsChange(if (tag in tags) tags - tag else tags + tag) },
                    label = { Text(label) },
                    enabled = !saving && !deleting,
                )
            }
        }
        error?.let { ActionErrorText(it, Modifier.padding(top = 4.dp)) }
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.End) {
            TextButton(
                onClick = onDelete,
                enabled = !saving && !deleting,
                modifier =
                    Modifier
                        .semantics { contentDescription = deleteActivityDescription }
                        .testTag("activity-delete"),
            ) {
                Text(tr("common_delete"), color = MaterialTheme.colorScheme.error)
            }
            TextButton(onClick = onCancel, enabled = !saving && !deleting) { Text(tr("common_cancel")) }
            KondisButton(
                onClick = onSave,
                enabled = !saving && !deleting,
            ) { Text(if (saving) tr("saving") else tr("common_save")) }
        }
    }
}
