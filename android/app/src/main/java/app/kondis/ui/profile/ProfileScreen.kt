package app.kondis.ui.profile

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.EmojiEvents
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.Activity
import app.kondis.model.MonthTotals
import app.kondis.model.ProfileRecords
import app.kondis.model.UnitSystem
import app.kondis.model.displayName
import app.kondis.model.formatDistance
import app.kondis.model.formatDuration
import app.kondis.model.formatPace
import app.kondis.model.formatSpeed
import app.kondis.model.groupByLocalMonth
import app.kondis.model.localStart
import app.kondis.strength.estimateIn
import app.kondis.strength.weightIn
import app.kondis.ui.components.ActionErrorText
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.KondisOutlinedButton
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.LoadImage
import app.kondis.ui.components.StatCell
import app.kondis.ui.components.StatItem
import app.kondis.ui.components.UserAvatar
import app.kondis.ui.components.sportIcon
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import kotlinx.coroutines.flow.distinctUntilChanged
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * A person's page: who they are, their headline records and every activity they have done, a month at a time.
 * [userId] null is the signed-in account, the You tab.
 */
@Composable
fun ProfileRoute(
    userId: String?,
    units: UnitSystem,
    onBack: (() -> Unit)?,
    onActivityClick: (String) -> Unit,
    onBestEfforts: () -> Unit,
    onSettings: () -> Unit,
    viewModel: ProfileViewModel = hiltViewModel(),
) {
    // On each visit, and when the app comes back to the foreground: activities change in between.
    LifecycleStartEffect(userId) {
        viewModel.load(userId)
        onStopOrDispose {}
    }
    val state by viewModel.state.collectAsStateWithLifecycle()
    ProfileScreen(
        state = state,
        units = units,
        onBack = onBack,
        onActivityClick = onActivityClick,
        onBestEfforts = onBestEfforts,
        onSettings = onSettings,
        onLoadMore = viewModel::loadMore,
        onToggleFollow = viewModel::toggleFollow,
        onToggleBlock = viewModel::toggleBlock,
        onLoadImage = viewModel::loadImage,
    )
}

@Composable
internal fun ProfileScreen(
    state: ProfileUiState,
    units: UnitSystem,
    onBack: (() -> Unit)?,
    onActivityClick: (String) -> Unit,
    onBestEfforts: () -> Unit,
    onSettings: () -> Unit,
    onLoadMore: () -> Unit,
    onToggleFollow: () -> Unit,
    onToggleBlock: () -> Unit,
    onLoadImage: LoadImage = { _, _ -> null },
    zone: ZoneId = ZoneId.systemDefault(),
) {
    val listState = rememberLazyListState()
    val months = remember(state.activities, zone) { groupByLocalMonth(state.activities, zone) }
    LoadMoreNearEnd(listState, state, onLoadMore)

    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(bottom = 32.dp),
    ) {
        item(key = "header") {
            ProfileHeader(state, onBack, onSettings, onToggleFollow, onToggleBlock, onLoadImage)
        }
        val person = state.person
        when {
            person == null && state.loading -> {
                item(key = "loading") { Loading() }
            }

            person == null -> {
                item(key = "error") {
                    Message(tr("profile_unavailable"), state.errorMessage ?: tr("person_not_found"))
                }
            }

            person.relation.blockedByViewer && !state.own -> {
                item(key = "blocked") {
                    Message(tr("you_blocked_this_person"), tr("unblock_to_see_activities"))
                }
            }

            !state.canView -> {
                item(key = "locked") {
                    Message(tr("follow_to_see_activities"), tr("follow_to_see_activities_description"))
                }
            }

            else -> {
                item(key = "records") {
                    RecordsRow(state.records, state.own, units, onBestEfforts)
                }
                if (state.activities.isEmpty()) {
                    item(key = "empty") {
                        if (state.loading) {
                            Loading()
                        } else {
                            Message(
                                tr("no_activities"),
                                if (state.own) tr("your_activities_description") else tr("athlete_no_activity"),
                            )
                        }
                    }
                }
                months.forEach { month ->
                    item(key = "month-${month.month}") {
                        MonthHeader(month.month, state.totals[month.month], units)
                    }
                    items(month.activities, key = { it.id }) { activity ->
                        LogRow(activity, units, zone) { onActivityClick(activity.id) }
                    }
                }
                if (state.loadingMore) item(key = "more") { Loading() }
                if (state.loadMoreFailed) {
                    item(key = "more-failed") {
                        Text(
                            tr("profile_load_failed"),
                            modifier =
                                Modifier
                                    .fillMaxWidth()
                                    .clickable(role = Role.Button, onClick = onLoadMore)
                                    .padding(20.dp),
                            color = Kondis.colors.danger,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LoadMoreNearEnd(
    listState: LazyListState,
    state: ProfileUiState,
    onLoadMore: () -> Unit,
) {
    LaunchedEffect(
        listState,
        state.activities.size,
        state.nextCursor,
        state.loading,
        state.loadingMore,
        state.loadMoreFailed,
    ) {
        snapshotFlow {
            val info = listState.layoutInfo
            (info.visibleItemsInfo.lastOrNull()?.index ?: -1) to info.totalItemsCount
        }.distinctUntilChanged()
            .collect { (lastVisible, total) ->
                val more =
                    state.nextCursor != null && !state.loading && !state.loadingMore && !state.loadMoreFailed
                if (more && total > 0 && lastVisible >= total - 6) onLoadMore()
            }
    }
}

@Composable
private fun ProfileHeader(
    state: ProfileUiState,
    onBack: (() -> Unit)?,
    onSettings: () -> Unit,
    onToggleFollow: () -> Unit,
    onToggleBlock: () -> Unit,
    onLoadImage: LoadImage,
) {
    val person = state.person
    Column(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
        Row(
            Modifier.fillMaxWidth().padding(start = if (onBack == null) 20.dp else 8.dp, top = 12.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (onBack != null) {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = tr("back"))
                }
            }
            if (person != null) {
                UserAvatar(person.user.name, person.user.avatarUrl, onLoadImage, size = 56.dp)
                Column(Modifier.weight(1f).padding(start = 14.dp)) {
                    Text(
                        if (state.own) tr("you") else tr("athlete"),
                        style = MaterialTheme.typography.labelMedium,
                        color = Kondis.colors.textMuted,
                    )
                    Text(
                        person.user.name,
                        style = MaterialTheme.typography.headlineSmall,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            } else {
                Spacer(Modifier.weight(1f))
            }
            if (state.own) {
                IconButton(onClick = onSettings) {
                    Icon(Icons.Rounded.Settings, contentDescription = tr("settings"))
                }
            }
        }
        if (person != null && !state.own && !person.relation.blockedViewer) {
            val relation = person.relation
            Row(
                Modifier.fillMaxWidth().padding(start = 20.dp, top = 14.dp, end = 20.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (!relation.blockedByViewer) {
                    val followLabel =
                        when {
                            relation.following -> tr("unfollow")
                            relation.outgoingRequest -> tr("cancel_request")
                            else -> tr("follow")
                        }
                    if (relation.following || relation.outgoingRequest) {
                        KondisOutlinedButton(
                            onClick = onToggleFollow,
                            enabled = !state.busy,
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(followLabel)
                        }
                    } else {
                        KondisButton(onClick = onToggleFollow, enabled = !state.busy, modifier = Modifier.weight(1f)) {
                            Text(followLabel)
                        }
                    }
                }
                KondisOutlinedButton(onClick = onToggleBlock, enabled = !state.busy) {
                    Text(if (relation.blockedByViewer) tr("unblock") else tr("block"))
                }
            }
            if (relation.outgoingRequest) {
                Text(
                    tr("request_pending"),
                    modifier = Modifier.padding(start = 20.dp, top = 8.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = Kondis.colors.textMuted,
                )
            }
        }
        state.actionError?.let { ActionErrorText(it, Modifier.padding(start = 20.dp, top = 8.dp, end = 20.dp)) }
        if (person != null && state.errorMessage != null) {
            Text(
                state.errorMessage,
                Modifier.padding(start = 20.dp, top = 8.dp, end = 20.dp),
                color = Kondis.colors.danger,
            )
        }
    }
}

@Composable
private fun RecordsRow(
    records: ProfileRecords?,
    own: Boolean,
    units: UnitSystem,
    onBestEfforts: () -> Unit,
) {
    if (records == null) return
    if (records.isEmpty && !own) return
    KondisPanel(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        onClick = if (own) onBestEfforts else null,
    ) {
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, top = 12.dp, end = 8.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(tr("profile_records"), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            if (own) {
                Text(
                    tr("profile_all_best_efforts"),
                    style = MaterialTheme.typography.labelMedium,
                    color = Kondis.colors.accentText,
                )
                Icon(
                    Icons.Rounded.ChevronRight,
                    contentDescription = null,
                    tint = Kondis.colors.accentText,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
        if (records.isEmpty) {
            Text(
                tr("profile_no_records"),
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = Kondis.colors.textMuted,
            )
            return@KondisPanel
        }
        val cells =
            buildList {
                records.run5k?.let { add(StatItem(tr("profile_fastest_5k"), formatDuration(it.value)) to null) }
                records.longestRide?.let {
                    add(StatItem(tr("profile_longest_ride"), formatDistance(it.value, units)) to null)
                }
                records.topLifts.forEach { lift ->
                    val e1rm = lift.e1rm ?: return@forEach
                    add(
                        StatItem(lift.exercise.name, estimateIn(e1rm.value, units.weightUnit)) to
                            tr("strength_e1rm_short"),
                    )
                }
            }
        cells.chunked(2).forEachIndexed { index, pair ->
            if (index > 0) Hairline(Modifier.padding(horizontal = 16.dp))
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                pair.forEach { (stat, caption) ->
                    Column(Modifier.weight(1f).padding(vertical = 10.dp)) {
                        StatCell(stat, valueSize = 22.dp)
                        caption?.let {
                            Text(it, style = MaterialTheme.typography.labelSmall, color = Kondis.colors.textMuted)
                        }
                    }
                }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun MonthHeader(
    month: YearMonth,
    totals: MonthTotals?,
    units: UnitSystem,
) {
    Column(Modifier.fillMaxWidth().padding(top = 20.dp)) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            Text(formatMonth(month, currentLocale()), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        }
        totals?.let {
            val parts =
                buildList {
                    add(
                        if (it.count == 1) tr("profile_activities_one") else tr("profile_activities", it.count),
                    )
                    if (it.distance > 0) add(formatDistance(it.distance, units))
                    if (it.movingTime > 0) add(formatHoursMinutes(it.movingTime))
                    if (it.volumeKg >
                        0
                    ) {
                        add(
                            "${tr(
                                "strength_volume",
                            )} ${formatVolume(it.volumeKg, units.weightUnit, currentLocale())}",
                        )
                    }
                }
            Text(
                parts.joinToString(" · "),
                modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 8.dp),
                style = MaterialTheme.typography.bodySmall.tabular(),
                color = Kondis.colors.textMuted,
            )
        }
        Hairline()
    }
}

/**
 * One activity on one dense row: the day, the sport, the name and three figures in fixed columns, so a
 * month reads down each column whatever the sport.
 */
@Composable
internal fun LogRow(
    activity: Activity,
    units: UnitSystem,
    zone: ZoneId,
    onClick: () -> Unit,
) {
    val locale = currentLocale()
    val start = remember(activity.startedAt, activity.timezoneOffsetMinutes, zone) { activity.localStart(zone) }
    val strength = activity.strength
    // As on the feed card: the first time a lift is done sets records, but they are no news.
    val records = strength?.records?.size ?: activity.achievementCount ?: 0
    Column(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .background(Kondis.colors.page),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Column(Modifier.width(34.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    start?.let { DateTimeFormatter.ofPattern("EEE", locale).format(it) }.orEmpty(),
                    style = MaterialTheme.typography.labelSmall,
                    color = Kondis.colors.textMuted,
                    maxLines = 1,
                )
                Text(
                    start?.dayOfMonth?.toString().orEmpty(),
                    style = MaterialTheme.typography.titleMedium.tabular(),
                )
            }
            Box(Modifier.padding(start = 10.dp, top = 2.dp).size(22.dp), contentAlignment = Alignment.Center) {
                Icon(
                    sportIcon(activity.sport),
                    contentDescription = null,
                    tint = Kondis.colors.textMuted,
                    modifier = Modifier.size(20.dp),
                )
            }
            Column(Modifier.weight(1f).padding(start = 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        activity.displayName(),
                        modifier = Modifier.weight(1f, fill = false),
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (records > 0) RecordCount(records)
                }
                Row(Modifier.padding(top = 3.dp)) {
                    logColumns(activity, units).forEachIndexed { index, value ->
                        Text(
                            value,
                            modifier = Modifier.width(columnWidths[index]),
                            style = MaterialTheme.typography.bodyMedium.tabular(),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                strength?.topSets?.maxByOrNull { it.weightKg }?.let { top ->
                    Text(
                        "${top.exerciseName} ${
                            tr(
                                "strength_weight_times_reps",
                                weightIn(top.weightKg, strength.weightUnit ?: units.weightUnit),
                                top.reps,
                            )
                        }",
                        modifier = Modifier.padding(top = 1.dp),
                        style = MaterialTheme.typography.bodySmall.tabular(),
                        color = Kondis.colors.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        Hairline(Modifier.padding(start = 92.dp))
    }
}

private val columnWidths = listOf(84.dp, 76.dp, 96.dp)

/** The row's three figures: distance, moving time and pace or speed; or lifts, sets and volume. */
@Composable
private fun logColumns(
    activity: Activity,
    units: UnitSystem,
): List<String> {
    val strength = activity.strength
    if (strength != null) {
        val lifts = strength.exerciseCount ?: strength.exercises.size
        return listOf(
            if (lifts == 1) tr("profile_lifts_one") else tr("profile_lifts", lifts),
            if (strength.sets == 1) tr("profile_sets_one") else tr("profile_sets", strength.sets),
            if (strength.volumeKg >
                0
            ) {
                formatVolume(strength.volumeKg, strength.weightUnit ?: units.weightUnit, currentLocale())
            } else {
                ""
            },
        )
    }
    val metrics = activity.metrics
    val sport = activity.sport
    val pace = sport.contains("run") || sport == "walk" || sport == "hike"
    val distance = metrics?.distance?.takeIf { it > 0 }
    return listOf(
        distance?.let { formatDistance(it, units) }.orEmpty(),
        formatDuration(metrics?.movingTime ?: metrics?.elapsedTime),
        when {
            distance == null -> ""
            pace -> formatPace(metrics.avgSpeed, units)
            else -> formatSpeed(metrics.avgSpeed, units)
        },
    )
}

@Composable
private fun RecordCount(count: Int) {
    val description = if (count == 1) tr("profile_records_count_one") else tr("profile_records_count", count)
    Row(Modifier.padding(start = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(
            Icons.Rounded.EmojiEvents,
            contentDescription = description,
            tint = Kondis.colors.medalGold,
            modifier = Modifier.size(15.dp),
        )
        Text(
            count.toString(),
            modifier = Modifier.padding(start = 2.dp),
            style = MaterialTheme.typography.labelSmall.tabular(),
            color = Kondis.colors.medalGold,
        )
    }
}

@Composable
private fun Loading() {
    Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
    }
}

@Composable
private fun Message(
    title: String,
    body: String,
) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 28.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Start)
        Text(
            body,
            modifier = Modifier.padding(top = 4.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = Kondis.colors.textMuted,
        )
    }
}

/** The app's locale, read so a language change recomposes the page. */
@Composable
private fun currentLocale() = LocalConfiguration.current.locales[0]

/** Figures of equal width, so numbers line up down a column. */
private fun TextStyle.tabular(): TextStyle = copy(fontFeatureSettings = "tnum")
