package app.kondis.ui.feed

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import app.kondis.data.ActivityRepository
import app.kondis.model.UnitSystem
import app.kondis.model.formatDateTime
import app.kondis.strength.LiveStrengthCard
import app.kondis.ui.components.ActionErrorText
import app.kondis.ui.components.ActivityCard
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.KONDIS_LOGO
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.LoadImage
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.dropWhile
import kotlinx.coroutines.flow.first

@Composable
fun FeedRoute(
    units: UnitSystem,
    viewerId: String?,
    onActivityClick: (String) -> Unit,
    onPeopleClick: () -> Unit,
    onLiveStrengthClick: (String) -> Unit = {},
    viewModel: FeedViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    FeedScreen(
        state = state,
        units = units,
        viewerId = viewerId,
        onSearchChange = viewModel::setSearch,
        onRefresh = viewModel::refresh,
        onLoadMore = viewModel::loadMore,
        onLike = viewModel::setLiked,
        onSyncQueuedWorkouts = viewModel::syncQueuedWorkouts,
        onActivityClick = onActivityClick,
        onPeopleClick = onPeopleClick,
        onLiveStrengthClick = onLiveStrengthClick,
        onLoadImage = viewModel::loadImage,
        onNearTop = { viewModel.setNearTop(it, viewerId) },
        onHide = viewModel::hide,
    )
}

@Composable
fun FeedScreen(
    state: FeedUiState,
    units: UnitSystem,
    onSearchChange: (String) -> Unit,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onLike: (String, Boolean) -> Unit,
    onSyncQueuedWorkouts: () -> Unit,
    onActivityClick: (String) -> Unit,
    onPeopleClick: () -> Unit,
    onLoadImage: LoadImage = { _, _ -> null },
    onLiveStrengthClick: (String) -> Unit = {},
    viewerId: String? = null,
    onNearTop: (Boolean) -> Unit = {},
    onHide: () -> Unit = {},
) {
    val pullToRefreshState = rememberPullToRefreshState()
    val listState = rememberLazyListState()
    var searchVisible by remember { mutableStateOf(false) }
    val initialLoading =
        state.activities.isEmpty() &&
            state.total == null &&
            state.errorMessage == null

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(listState, lifecycle, viewerId) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                snapshotFlow { listState.firstVisibleItemIndex < NEAR_TOP }.collect { onNearTop(it) }
            } finally {
                onHide()
            }
        }
    }

    // The list holds on to the card it shows first, so new ones would come in above it, out of sight.
    DisposableEffect(state.activities.firstOrNull()?.id) {
        val atStart = listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0
        if (atStart && !listState.isScrollInProgress) listState.requestScrollToItem(0)
        onDispose {}
    }

    // After a failed page only a new scroll asks again, once. The error row and the spinner move the other rows, so
    // what is visible can change without the reader doing anything.
    val awaitScroll = state.pageFailed && !state.moreCached
    // Also once loading ends: the page may have been for another search, and the end is still in view.
    LaunchedEffect(
        listState,
        state.activities.size,
        state.nextCursor,
        state.moreCached,
        state.loadingMore,
        awaitScroll,
    ) {
        if (state.nextCursor == null && !state.moreCached) return@LaunchedEffect
        val nearEnd =
            snapshotFlow {
                val lastVisible =
                    listState.layoutInfo.visibleItemsInfo
                        .lastOrNull()
                        ?.index ?: -1
                lastVisible >= state.activities.size - 3
            }
        if (awaitScroll) {
            snapshotFlow { listState.isScrollInProgress }
                // The scroll that was going on when the page failed does not count.
                .dropWhile { it }
                .collectLatest { scrolling ->
                    if (scrolling) {
                        nearEnd.first { it }
                        onLoadMore()
                    }
                }
        } else {
            nearEnd.collect { if (it) onLoadMore() }
        }
    }
    PullToRefreshBox(
        isRefreshing = state.refreshing,
        onRefresh = onRefresh,
        state = pullToRefreshState,
        modifier = Modifier.fillMaxSize().imePadding().testTag("activities-feed"),
    ) {
        Column(Modifier.fillMaxSize()) {
            FeedHeader(
                searchVisible = searchVisible,
                onToggleSearch = { searchVisible = !searchVisible },
                onPeopleClick = onPeopleClick,
            )
            if (state.queuedWorkouts.isNotEmpty() || state.showSyncComplete) {
                SyncStatusCard(
                    queuedWorkouts = state.queuedWorkouts,
                    showSyncComplete = state.showSyncComplete,
                    onSync = onSyncQueuedWorkouts,
                    modifier = Modifier.padding(start = 12.dp, top = 12.dp, end = 12.dp),
                )
            }
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().testTag("activities-list"),
                contentPadding =
                    PaddingValues(
                        start = 12.dp,
                        top = 12.dp,
                        end = 12.dp,
                        bottom = 24.dp,
                    ),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (initialLoading) {
                    item {
                        Box(
                            modifier = Modifier.fillParentMaxSize(),
                            contentAlignment = Alignment.Center,
                        ) {
                            CircularProgressIndicator()
                        }
                    }
                } else {
                    if (searchVisible) {
                        item {
                            OutlinedTextField(
                                value = state.search,
                                onValueChange = onSearchChange,
                                modifier = Modifier.fillMaxWidth(),
                                singleLine = true,
                                leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
                                placeholder = { Text(tr("search_activities")) },
                                colors =
                                    OutlinedTextFieldDefaults.colors(
                                        unfocusedContainerColor = Kondis.colors.surface,
                                        focusedContainerColor = Kondis.colors.surface,
                                    ),
                            )
                        }
                    }
                    state.errorMessage?.let { error ->
                        item {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(
                                    Icons.Rounded.CloudOff,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.error,
                                )
                                ActionErrorText(error, Modifier.weight(1f))
                                TextButton(onClick = onRefresh) { Text(tr("retry")) }
                            }
                        }
                    }
                    items(state.liveStrength, key = { "live-${it.id}" }) { activity ->
                        activity.strength?.let { progress ->
                            LiveStrengthCard(activity, progress) { onLiveStrengthClick(progress.workoutId) }
                        }
                    }
                    if (state.activities.isEmpty() && !state.refreshing) {
                        item {
                            Box(
                                modifier = Modifier.fillParentMaxSize().padding(horizontal = 16.dp, vertical = 72.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    Text(
                                        if (state.search.isBlank()) {
                                            tr(
                                                "nothing_to_see",
                                            )
                                        } else {
                                            tr("no_matching_activities")
                                        },
                                        style = MaterialTheme.typography.titleLarge,
                                    )
                                    Text(
                                        style = MaterialTheme.typography.bodyLarge,
                                        text =
                                            if (state.search.isBlank()) {
                                                tr("record_a_activity")
                                            } else {
                                                tr("try_different_name_or_sport")
                                            },
                                        modifier = Modifier.padding(top = 8.dp),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
                items(state.activities, key = { it.id }) { activity ->
                    ActivityCard(
                        activity,
                        units,
                        onClick = { onActivityClick(activity.id) },
                        onLike = { onLike(activity.id, !activity.viewerLiked) },
                        onLoadImage = onLoadImage,
                        viewerId = viewerId,
                        modifier = Modifier.testTag("activity-card-${activity.id}"),
                    )
                }
                if (state.loadingMore) {
                    item {
                        Box(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            CircularProgressIndicator(strokeWidth = 2.dp)
                        }
                    }
                }
            }
        }
    }
}

/** Brand and actions on the page color, separated from the list by a hairline. */
@Composable
private fun FeedHeader(
    searchVisible: Boolean,
    onToggleSearch: () -> Unit,
    onPeopleClick: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().background(Kondis.colors.page)) {
        Row(
            modifier = Modifier.fillMaxWidth().height(60.dp).padding(start = 18.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(KONDIS_LOGO, fontSize = 22.sp)
            Text(
                tr("app_name"),
                modifier = Modifier.weight(1f).padding(start = 8.dp),
                style = MaterialTheme.typography.titleLarge,
            )
            IconButton(onClick = onToggleSearch) {
                Icon(
                    Icons.Outlined.Search,
                    contentDescription = tr("search_activities"),
                    tint = if (searchVisible) Kondis.colors.accentText else Kondis.colors.text,
                )
            }
            IconButton(onClick = onPeopleClick) {
                Icon(Icons.Outlined.PersonAdd, contentDescription = tr("find_people"))
            }
        }
        Hairline()
    }
}

@Composable
private fun SyncStatusCard(
    queuedWorkouts: List<app.kondis.data.QueuedWorkout>,
    showSyncComplete: Boolean,
    onSync: () -> Unit,
    modifier: Modifier = Modifier,
) {
    KondisPanel(modifier = modifier.fillMaxWidth().testTag("sync-status")) {
        if (!showSyncComplete) {
            Column(Modifier.padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.CloudUpload, contentDescription = null, tint = Kondis.colors.accentText)
                    Column(Modifier.weight(1f).padding(start = 12.dp)) {
                        Text(
                            tr(
                                if (queuedWorkouts.size ==
                                    1
                                ) {
                                    "activity_waiting_to_sync"
                                } else {
                                    "activities_waiting_to_sync"
                                },
                                queuedWorkouts.size,
                            ),
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Text(
                            tr("activities_saved_on_device"),
                            style = MaterialTheme.typography.bodySmall,
                            color = Kondis.colors.textMuted,
                        )
                    }
                    TextButton(onClick = onSync, modifier = Modifier.testTag("sync-now")) { Text(tr("sync_now")) }
                }
                queuedWorkouts.forEach { workout ->
                    Row(Modifier.padding(start = 36.dp, top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            workout.title.ifBlank { tr("activity") },
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Text(
                            formatDateTime(workout.startedAt),
                            modifier = Modifier.padding(start = 8.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = Kondis.colors.textMuted,
                        )
                    }
                    val problem =
                        workout.failure?.let { reason ->
                            listOf(tr("activity_import_failed"), reason).filter(String::isNotBlank).joinToString(": ")
                        } ?: tr("activity_deleted_on_server").takeIf { workout.deletedOnServer }
                    problem?.let {
                        Text(
                            it,
                            modifier = Modifier.padding(start = 36.dp, top = 2.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = Kondis.colors.danger,
                        )
                    }
                }
            }
        } else {
            Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.CloudDone, contentDescription = null, tint = Kondis.colors.success)
                Text(
                    tr("everything_uploaded"),
                    modifier = Modifier.padding(start = 12.dp).testTag("sync-complete"),
                    style = MaterialTheme.typography.titleSmall,
                )
            }
        }
    }
}

/** So near the start of the feed that the reader's card is still there when a new first page replaces it. */
private const val NEAR_TOP = ActivityRepository.FEED_PAGE_SIZE / 2
