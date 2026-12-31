package app.kondis.ui.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.BestEffortHistory
import app.kondis.model.BestEffortHistoryEffort
import app.kondis.model.UnitSystem
import app.kondis.model.formatDistance
import app.kondis.model.formatDuration
import app.kondis.model.formatElevation
import app.kondis.model.formatPace
import app.kondis.model.formatSpeed
import app.kondis.model.sportLabel
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.ActionErrorText
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.KondisPanelRow
import app.kondis.ui.components.KondisTopBar
import app.kondis.ui.components.MedalIcon
import app.kondis.ui.components.achievementColor
import app.kondis.ui.components.bestEffortLabel
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.floor
import kotlin.math.roundToInt

/** The sport tabs at the top of best efforts. "strength" opens a lift rather than an effort type. */
internal const val STRENGTH = "strength"

/**
 * Best efforts for a sport: running and riding records by effort type, or for [STRENGTH], a lift's records,
 * where [type] is the exercise id, or empty for the lift trained most lately.
 */
@Composable
fun BestEffortsRoute(
    sport: String,
    type: String,
    units: UnitSystem,
    onBack: () -> Unit,
    onActivityClick: (String) -> Unit,
    onNavigate: (String, String) -> Unit,
) {
    if (sport == STRENGTH) {
        StrengthBestsRoute(type.ifEmpty { null }, units, onBack, onActivityClick, onNavigate)
        return
    }
    val viewModel: BestEffortsViewModel = hiltViewModel()
    LaunchedEffect(sport, type) { viewModel.load(sport, type) }
    val state by viewModel.state.collectAsStateWithLifecycle()
    BestEffortsScreen(state, sport, type, units, onBack, onActivityClick, onNavigate)
}

@Composable
internal fun BestEffortsScreen(
    state: BestEffortsUiState,
    sport: String,
    type: String,
    units: UnitSystem,
    onBack: () -> Unit,
    onActivityClick: (String) -> Unit,
    onNavigate: (String, String) -> Unit,
) {
    // The list needs every row to be a different one, so an effort that came twice is shown once.
    val efforts =
        remember(state.history) {
            state.history
                ?.efforts
                .orEmpty()
                .distinctBy(::effortKey)
        }
    val charted = remember(efforts) { chartedEfforts(efforts) }
    val chart = rememberProgressChartState(type)
    val listState = rememberLazyListState()
    val sync = remember(state.history) { HistorySync() }
    // Strava-style annual bests: each year ranks on its own, so this year's best still counts when the all-time
    // record is out of reach.
    val years =
        remember(efforts) {
            efforts
                .sortedByDescending { it.startedAt }
                .groupBy { it.year }
                .toSortedMap(compareByDescending { it })
        }
    SyncChartAndList(
        sync,
        keys = remember(charted) { charted.map { effortKey(it.first) } },
        itemOf = { effortKey(charted[it].first) },
        chart = chart,
        list = listState,
    )
    Column(Modifier.fillMaxSize()) {
        KondisTopBar(tr("best_efforts"), onBack = onBack)
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            state = listState,
            contentPadding = PaddingValues(bottom = 32.dp),
        ) {
            item { SportSwitch(sport, onNavigate) }
            state.history?.let { history ->
                item {
                    ChoiceChips(
                        label = tr("effort"),
                        choices = history.options.map { it.type to bestEffortLabel(it.type) },
                        selected = type,
                        onSelect = { onNavigate(history.sport, it) },
                    )
                }
            }
            state.errorMessage?.let { error -> item { ErrorLine(error) } }
            val history = state.history ?: return@LazyColumn
            val podium = efforts.filter { it.overallRank in 1..3 }.sortedBy { it.overallRank }
            if (podium.isNotEmpty()) {
                item { RecordHero(podium, history, bestEffortLabel(history.type), units, onActivityClick) }
            }
            if (charted.size > 1) {
                item { BestEffortSection(tr("progress_over_time")) }
                // The chart pins to the top while the history scrolls under it, and the two follow each other.
                stickyHeader(key = CHART_KEY) {
                    Box(
                        Modifier
                            .onSizeChanged { sync.chartHeight = it.height }
                            .background(Kondis.colors.page)
                            .padding(vertical = 8.dp),
                    ) {
                        TrendChart(history, charted, chart, units)
                    }
                }
            }
            if (years.isNotEmpty()) item { BestEffortSection(tr("effort_history")) }
            // Each row's place in the list, after the switch, the chips, any error, the record card, the chart's
            // title and the chart itself, and the history title, so the chart can scroll the list to it.
            var itemIndex =
                2 + (if (state.errorMessage != null) 1 else 0) + (if (podium.isNotEmpty()) 1 else 0) +
                    (if (charted.size > 1) 2 else 0) + 1
            years.forEach { (year, ofYear) ->
                itemIndex =
                    historyYear(
                        year,
                        ofYear,
                        key = ::effortKey,
                        firstIndex = itemIndex,
                        sync = sync,
                        best = { effortValue(ofYear.minBy { it.yearRank }, history, units) },
                    ) { effort -> HistoryRow(effort, history, units, onActivityClick) }
            }
        }
    }
}

/**
 * A year of an effort history: its heading and a panel of its [efforts]. Every row is a list item of its own, so a
 * year of hundreds of efforts costs only the rows in view. [key] must be unique in the whole list. Records each row's
 * place in the list, counting from [firstIndex], and returns the place after the last.
 */
internal fun <T> LazyListScope.historyYear(
    year: Int,
    efforts: List<T>,
    key: (T) -> String,
    firstIndex: Int,
    sync: HistorySync,
    best: () -> String,
    row: @Composable (T) -> Unit,
): Int {
    item(key = "year-$year") { YearHeader(year, best()) }
    efforts.forEachIndexed { index, effort -> sync.items[key(effort)] = firstIndex + 1 + index }
    items(efforts.size, key = { key(efforts[it]) }, contentType = { HISTORY_ROW }) { index ->
        KondisPanelRow(
            first = index == 0,
            last = index == efforts.lastIndex,
            modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth(),
        ) {
            row(efforts[index])
            if (index < efforts.lastIndex) Hairline(Modifier.padding(start = 16.dp))
        }
    }
    return firstIndex + 1 + efforts.size
}

/** Run, ride and strength as one segmented control, as on the web. */
@Composable
internal fun SportSwitch(
    sport: String,
    onNavigate: (String, String) -> Unit,
) {
    val shape = MaterialTheme.shapes.small
    Row(
        Modifier
            .padding(start = 16.dp, top = 16.dp, end = 16.dp)
            .fillMaxWidth()
            .clip(shape)
            .background(Kondis.colors.surfaceMuted)
            .border(1.dp, Kondis.colors.border, shape)
            .padding(3.dp)
            .selectableGroup(),
    ) {
        listOf(
            Triple("run", "5k", tr("run")),
            Triple("ride", "10k", tr("ride")),
            Triple(STRENGTH, "", tr("best_efforts_strength")),
        ).forEach { (key, firstType, label) ->
            val selected = sport == key
            val segment = MaterialTheme.shapes.extraSmall
            Box(
                Modifier
                    .weight(1f)
                    .heightIn(min = 40.dp)
                    .clip(segment)
                    .then(
                        if (selected) {
                            Modifier.background(Kondis.colors.surface).border(1.dp, Kondis.colors.border, segment)
                        } else {
                            Modifier
                        },
                    ).selectable(selected = selected, role = Role.Tab) {
                        if (!selected) onNavigate(key, firstType)
                    },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    style = MaterialTheme.typography.labelLarge,
                    color = if (selected) Kondis.colors.text else Kondis.colors.textMuted,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                )
            }
        }
    }
}

/**
 * A labelled row of choices that scrolls sideways, opened at the chosen one so it is always in view.
 * [choices] pairs each key with its label.
 */
@Composable
internal fun ChoiceChips(
    label: String,
    choices: List<Pair<String, String>>,
    selected: String?,
    onSelect: (String) -> Unit,
) {
    // Open one chip before the chosen one, so it sits in view with a neighbour on each side.
    val selectedIndex = (choices.indexOfFirst { it.first == selected } - 1).coerceAtLeast(0)
    val listState = rememberLazyListState(initialFirstVisibleItemIndex = selectedIndex)
    Column(Modifier.padding(top = 20.dp)) {
        Text(
            label,
            modifier = Modifier.padding(horizontal = 20.dp),
            style = MaterialTheme.typography.labelMedium,
            color = Kondis.colors.textMuted,
        )
        LazyRow(
            state = listState,
            modifier = Modifier.padding(top = 8.dp).selectableGroup(),
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            itemsIndexed(choices, key = { _, choice -> choice.first }) { _, (key, text) ->
                val chosen = key == selected
                val shape = MaterialTheme.shapes.small
                Box(
                    Modifier
                        .heightIn(min = 40.dp)
                        .clip(shape)
                        .background(if (chosen) Kondis.colors.accentSoft else Kondis.colors.surface)
                        .border(1.dp, if (chosen) Kondis.colors.accentText else Kondis.colors.border, shape)
                        .selectable(selected = chosen, role = Role.RadioButton) { if (!chosen) onSelect(key) }
                        .padding(horizontal = 14.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text,
                        style = MaterialTheme.typography.labelLarge,
                        color = if (chosen) Kondis.colors.accentText else Kondis.colors.text,
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }
        }
    }
}

@Composable
internal fun BestEffortSection(
    title: String,
    modifier: Modifier = Modifier,
    note: String? = null,
) {
    Column(modifier.padding(start = 20.dp, top = 28.dp, end = 20.dp, bottom = 10.dp)) {
        Text(title, style = MaterialTheme.typography.titleLarge)
        note?.let {
            Text(
                it,
                modifier = Modifier.padding(top = 2.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = Kondis.colors.textMuted,
            )
        }
    }
}

@Composable
internal fun ErrorLine(error: ActionError) {
    Row(Modifier.padding(start = 20.dp, top = 20.dp, end = 20.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Rounded.CloudOff, contentDescription = null, tint = Kondis.colors.danger)
        ActionErrorText(error, Modifier.padding(start = 10.dp))
    }
}

/**
 * The all-time best, large, named for what it is ("5K PR"), with the second and third best beside each other
 * below it. Each opens its activity.
 */
@Composable
private fun RecordHero(
    podium: List<BestEffortHistoryEffort>,
    history: BestEffortHistory,
    label: String,
    units: UnitSystem,
    onActivityClick: (String) -> Unit,
) {
    RecordPodium(
        podium.map { effort ->
            PodiumEntry(
                rank = effort.overallRank,
                title = rankTitle(effort.overallRank, history, label),
                value = effortValue(effort, history, units),
                secondary = secondaryValue(effort, history, units),
                name = effort.activityName ?: sportLabel(effort.sport),
                date = formatDate(effort.startedAt),
                activityId = effort.activityId,
            )
        },
        onActivityClick,
    )
}

/** One of the best three on a record card. */
internal data class PodiumEntry(
    val rank: Int,
    /** What it is: "5K PR", "2nd fastest 5K". */
    val title: String,
    val value: String,
    /** A pace, a speed or a time beside the value, if there is one. */
    val secondary: String?,
    val name: String,
    val date: String,
    val activityId: String,
)

/**
 * A record card: the best, large and named for what it is, with the second and third best beside each other
 * below it. Each opens its activity.
 */
@Composable
internal fun RecordPodium(
    podium: List<PodiumEntry>,
    onActivityClick: (String) -> Unit,
) {
    val best = podium.firstOrNull() ?: return
    KondisPanel(Modifier.padding(start = 16.dp, top = 20.dp, end = 16.dp).fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable { onActivityClick(best.activityId) }
                .padding(start = 16.dp, top = 16.dp, end = 8.dp, bottom = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RankDisc(best.rank, 52.dp)
            Column(Modifier.weight(1f).padding(start = 16.dp)) {
                Text(best.title, style = MaterialTheme.typography.labelLarge, color = Kondis.colors.textMuted)
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(best.value, style = MaterialTheme.typography.displaySmall, maxLines = 1)
                    best.secondary?.let {
                        Text(
                            it,
                            modifier = Modifier.padding(start = 8.dp, bottom = 4.dp),
                            style = MaterialTheme.typography.titleMedium,
                            color = Kondis.colors.textMuted,
                            maxLines = 1,
                        )
                    }
                }
                Text(
                    "${best.name} · ${best.date}",
                    style = MaterialTheme.typography.bodySmall,
                    color = Kondis.colors.textMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            RowChevron()
        }
        val rest = podium.drop(1)
        if (rest.isEmpty()) return@KondisPanel
        Hairline()
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            rest.forEachIndexed { index, entry ->
                if (index > 0) Box(Modifier.fillMaxHeight().width(1.dp).background(Kondis.colors.border))
                Row(
                    Modifier
                        .weight(1f)
                        .clickable { onActivityClick(entry.activityId) }
                        .semantics(mergeDescendants = true) { contentDescription = entry.title }
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RankDisc(entry.rank, 30.dp)
                    Column(Modifier.padding(start = 10.dp)) {
                        Text(entry.value, style = MaterialTheme.typography.titleMedium, maxLines = 1)
                        Text(
                            entry.date,
                            style = MaterialTheme.typography.bodySmall,
                            color = Kondis.colors.textMuted,
                            maxLines = 1,
                        )
                    }
                }
            }
            if (rest.size == 1) Spacer(Modifier.weight(1f))
        }
    }
}

/** "10K, 2nd fastest" for a time, "Longest ride, 2nd best" for anything else. */
@Composable
private fun rankTitle(
    rank: Int,
    history: BestEffortHistory,
    label: String,
): String =
    when {
        rank == 1 -> tr("best_effort_pr", label)
        history.valueKind == "duration" -> tr("ranked_fastest_effort", ordinal(rank), label)
        else -> tr("best_effort_ranked", label, ordinal(rank))
    }

/** The rank in a disc of its medal colour: "PR" for the best, else the place. */
@Composable
private fun RankDisc(
    rank: Int,
    size: Dp,
) {
    Box(
        Modifier.size(size).clip(CircleShape).background(achievementColor(rank)),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            if (rank == 1) "PR" else rank.toString(),
            style = if (size > 40.dp) MaterialTheme.typography.titleMedium else MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Bold,
            color = Kondis.colors.surface,
        )
    }
}

@Composable
internal fun YearHeader(
    year: Int,
    best: String,
) {
    Row(
        Modifier.fillMaxWidth().padding(start = 20.dp, top = 16.dp, end = 20.dp, bottom = 8.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        Text(year.toString(), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        Text(
            tr("best_of_year_value", best),
            style = MaterialTheme.typography.bodySmall,
            color = Kondis.colors.textMuted,
        )
    }
}

/** An effort in its year, dated without the year, tagged when it was one of that year's best three. */
@Composable
private fun HistoryRow(
    effort: BestEffortHistoryEffort,
    history: BestEffortHistory,
    units: UnitSystem,
    onActivityClick: (String) -> Unit,
) {
    EffortHistoryRow(
        day = dayInYear(effort.startedAt),
        name = effort.activityName ?: sportLabel(effort.sport),
        value = effortValue(effort, history, units),
        secondary = secondaryValue(effort, history, units),
        yearRank = effort.yearRank,
        year = effort.year,
        onClick = { onActivityClick(effort.activityId) },
    )
}

/**
 * A row of an effort history: the day, without the year its group already gives, and the activity's name, a
 * medal when it was one of that year's best three, and the value with [secondary] under it. [tag] marks a row
 * out, such as the activity the screen was opened from.
 */
@Composable
internal fun EffortHistoryRow(
    day: String,
    name: String,
    value: String,
    secondary: String?,
    yearRank: Int,
    year: Int,
    onClick: () -> Unit,
    tag: String? = null,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(start = 16.dp, top = 12.dp, end = 8.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(day, style = MaterialTheme.typography.titleSmall)
                tag?.let { RowTag(it) }
            }
            Text(
                name,
                style = MaterialTheme.typography.bodySmall,
                color = Kondis.colors.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (yearRank in 1..3) YearMedal(yearRank, year)
        Column(Modifier.padding(start = 12.dp), horizontalAlignment = Alignment.End) {
            Text(value, style = MaterialTheme.typography.titleMedium)
            secondary?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = Kondis.colors.textMuted)
            }
        }
        RowChevron()
    }
}

/** A short label in the accent colour beside a row's date, such as "This run". */
@Composable
private fun RowTag(text: String) {
    Text(
        text,
        modifier =
            Modifier
                .padding(start = 8.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .background(Kondis.colors.accentSoft)
                .padding(horizontal = 6.dp, vertical = 1.dp),
        style = MaterialTheme.typography.labelSmall,
        color = Kondis.colors.accentText,
        maxLines = 1,
    )
}

/** A medal in the year's colours with the year beside it: one of that year's best three. */
@Composable
private fun YearMedal(
    rank: Int,
    year: Int,
) {
    val description = tr("ranked_best_of_year", ordinal(rank), year.toString())
    Row(
        Modifier
            .clip(MaterialTheme.shapes.extraSmall)
            .background(Kondis.colors.surfaceMuted)
            .semantics(mergeDescendants = true) { contentDescription = description }
            .padding(horizontal = 6.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        MedalIcon(tint = achievementColor(rank), modifier = Modifier.size(width = 13.dp, height = 15.dp))
        Text(
            year.toString(),
            modifier = Modifier.padding(start = 3.dp),
            style = MaterialTheme.typography.labelSmall,
            color = Kondis.colors.text,
        )
    }
}

@Composable
private fun RowChevron() {
    Icon(
        Icons.Rounded.ChevronRight,
        contentDescription = null,
        tint = Kondis.colors.textMuted,
        modifier = Modifier.padding(start = 4.dp).size(20.dp),
    )
}

/** Every effort over time, better up, so a run getting faster climbs. */
@Composable
private fun TrendChart(
    history: BestEffortHistory,
    charted: List<Pair<BestEffortHistoryEffort, Instant>>,
    chart: ProgressChartState,
    units: UnitSystem,
) {
    val points =
        remember(charted) {
            charted.map { (effort, at) ->
                ProgressPoint(
                    at,
                    effort.value,
                    rank = effort.overallRank.takeIf { it in 1..3 },
                    yearRank = effort.yearRank.takeIf { it in 1..3 },
                )
            }
        }
    val format = { value: Double -> kindValue(value, history.valueKind, units) }
    KondisPanel(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
        ProgressChart(
            points = points,
            formatValue = format,
            formatTick = format,
            formatDate = { formatDate(it.toString()) },
            modifier = Modifier.padding(16.dp),
            higherIsBetter = history.higherIsBetter,
            durations = history.valueKind == "duration",
            state = chart,
        )
    }
}

/** The efforts on the chart, oldest first, each with when it started. */
private fun chartedEfforts(efforts: List<BestEffortHistoryEffort>): List<Pair<BestEffortHistoryEffort, Instant>> =
    efforts
        .mapNotNull { effort -> runCatching { effort to Instant.parse(effort.startedAt) }.getOrNull() }
        .sortedBy { it.second }

private fun effortKey(effort: BestEffortHistoryEffort) = "${effort.activityId}@${effort.startedAt}"

/** Where a history row sits inside the list item that holds it, in pixels from the item's top. */
internal data class RowSpot(
    val item: Any,
    val top: Int,
    val bottom: Int,
)

/** What a pinned progress chart and the history list under it need to find each other's efforts. */
internal class HistorySync {
    var chartHeight = 0

    /** Each list item that is a history row or holds several, by key, with its place in the list. */
    val items = mutableMapOf<Any, Int>()

    /** Where the rows that share a list item sit in it. */
    val rows = mutableMapOf<String, RowSpot>()

    /** Where the pinned chart ends on screen: rows above it are hidden under it. */
    fun floor(list: LazyListState): Int {
        // A pinned header reports where it would have scrolled to, not where it is drawn, so the chart's own
        // height is the cut-off once it is pinned, and its bottom edge while it still scrolls with the page.
        val chartItem = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == CHART_KEY }
        return maxOf(chartHeight, chartItem?.let { it.offset + it.size } ?: 0)
    }

    /** The history rows laid out, with where their tops are on screen, top first. */
    fun rowTops(list: LazyListState): List<Pair<String, Int>> =
        list.layoutInfo.visibleItemsInfo
            .flatMap { item ->
                if (item.contentType == HISTORY_ROW) return@flatMap listOf(item.key as String to item.offset)
                rows.entries.filter { it.value.item == item.key }.map { it.key to item.offset + it.value.top }
            }.sortedBy { it.second }

    /**
     * Where the list is scrolled to, counted as [ProgressChartState.position] counts the chart: k when effort
     * k's row starts right under the chart, and part way to the next row's index as the list scrolls on to it.
     * [index] finds a row's chart column.
     */
    fun position(
        list: LazyListState,
        index: (String) -> Int,
    ): Float? {
        val floor = floor(list)
        val tops = rowTops(list).mapNotNull { (key, top) -> index(key).takeIf { it >= 0 }?.let { it to top } }
        val above = tops.indexOfLast { it.second <= floor }
        if (above < 0) return tops.firstOrNull()?.first?.toFloat()
        val (from, fromTop) = tops[above]
        val (to, toTop) =
            tops.getOrNull(above + 1) ?: run {
                // On a screen so low that the chart covers the list, the next row is not laid out. It is as high as
                // the last one that is.
                val row = list.layoutInfo.visibleItemsInfo.lastOrNull { it.contentType == HISTORY_ROW }
                return maxOf(0f, from - if (row == null) 0f else (floor - fromTop).toFloat() / row.size)
            }
        return from + (to - from) * (floor - fromTop).toFloat() / (toTop - fromTop)
    }

    /** The oldest history row whose top is on screen, or null while the history is still below it. */
    fun lowestRow(list: LazyListState): String? {
        val end = list.layoutInfo.viewportEndOffset
        return rowTops(list).lastOrNull { it.second < end }?.first
    }
}

/**
 * Records where this history row, [key], sits inside the list item [itemKey], whose coordinates [item] holds, so
 * the chart and the list can follow each other.
 */
internal fun Modifier.historyRow(
    sync: HistorySync,
    key: String,
    itemKey: Any,
    item: State<LayoutCoordinates?>,
): Modifier =
    onGloballyPositioned { row ->
        val holder = item.value?.takeIf { it.isAttached } ?: return@onGloballyPositioned
        val top = holder.localPositionOf(row, Offset.Zero).y.roundToInt()
        sync.rows[key] = RowSpot(itemKey, top, top + row.size.height)
    }

private enum class SyncDriver { CHART, LIST }

/**
 * Keeps the chart and the history list on the same efforts, as Strava does, and moves them together smoothly:
 * scroll the chart and the list glides so the row of the effort at the chart's right edge sits under the chart;
 * scroll the list and the chart glides so the effort of the row under it is at its right edge. Whichever one the
 * person last dragged leads, so the other's catching up never echoes back.
 */
@Composable
internal fun SyncChartAndList(
    sync: HistorySync,
    keys: List<String>,
    itemOf: (Int) -> Any,
    chart: ProgressChartState,
    list: LazyListState,
    showRow: (Int) -> Unit = {},
) {
    var driver by remember { mutableStateOf<SyncDriver?>(null) }
    LaunchedEffect(chart, list) {
        launch {
            chart.scroll.interactionSource.interactions.collect {
                if (it is DragInteraction.Start) driver = SyncDriver.CHART
            }
        }
        launch {
            list.interactionSource.interactions.collect { if (it is DragInteraction.Start) driver = SyncDriver.LIST }
        }
    }
    val indices = remember(keys) { keys.withIndex().associate { (index, key) -> key to index } }
    LaunchedEffect(sync, chart, keys) {
        snapshotFlow { chart.position() }
            .filterNotNull()
            .distinctUntilChanged()
            .collect { position ->
                if (keys.isEmpty()) return@collect
                onceLetGo(list, { driver == SyncDriver.CHART }) {
                    val from = floor(position).toInt().coerceIn(0, keys.lastIndex)
                    showRow(from)
                    val rowTops = {
                        sync
                            .rowTops(list)
                            .mapNotNull { (key, top) ->
                                indices[key]?.let { it to top }
                            }.toMap()
                    }
                    var tops = rowTops()
                    if (from !in tops) {
                        // The row is not laid out: jump to where it starts under the chart, and glide from there on.
                        val item = sync.items[itemOf(from)] ?: return@collect
                        list.scrollToItem(item, (sync.rows[keys[from]]?.top ?: 0) - sync.chartHeight)
                        tops = rowTops()
                    }
                    // Still not laid out when the chart covers the whole list, on a low screen.
                    val fromTop = tops[from] ?: sync.chartHeight
                    val toNext = (tops[from + 1] ?: fromTop) - fromTop
                    list.scrollBy(fromTop + toNext * (position - from) - sync.floor(list))
                }
            }
    }
    LaunchedEffect(sync, list, keys) {
        snapshotFlow { sync.position(list) { indices[it] ?: -1 } }
            .filterNotNull()
            .distinctUntilChanged()
            .collect { position ->
                onceLetGo(chart.scroll, { driver == SyncDriver.LIST }) { chart.scrollTo(position) }
            }
    }
    // As on Strava, the chart fills in the dots of the efforts the list has reached: the newest down to the lowest
    // row on screen. Before the history scrolls into view none are filled.
    LaunchedEffect(sync, list, keys) {
        snapshotFlow { sync.lowestRow(list) }
            .distinctUntilChanged()
            .collect { key ->
                if (key == null) {
                    chart.reachedFrom = keys.size
                    return@collect
                }
                indices[key]?.let { chart.reachedFrom = it }
            }
    }
}

/**
 * Runs [move], which scrolls [moved] after the one that [leads], but gives way to a finger that holds [moved].
 * Scrolling is then cancelled, which must not end the following for good: [moved] catches up when it is let go.
 */
private suspend inline fun onceLetGo(
    moved: ScrollableState,
    leads: () -> Boolean,
    move: () -> Unit,
) {
    while (leads()) {
        try {
            return move()
        } catch (_: CancellationException) {
            currentCoroutineContext().ensureActive()
        }
        // A frame at least, as a finger that has only just taken hold is not scrolling yet.
        withFrameNanos {}
        snapshotFlow { moved.isScrollInProgress }.first { !it }
    }
}

internal const val CHART_KEY = "progress-chart"

/** The content type of a list item that is one history row, with the row's key as its own. */
private const val HISTORY_ROW = "history-row"

/** "1st", "2nd", "3rd" in English, "1:a", "2:a", "3:e" in Swedish, as on the web. */
@Composable
internal fun ordinal(value: Int): String {
    val language = LocalConfiguration.current.locales[0].language
    if (language == "sv") {
        val tens = value % 100
        return "$value:${if (tens != 11 && tens != 12 && (value % 10 == 1 || value % 10 == 2)) "a" else "e"}"
    }
    val suffix =
        when {
            value % 100 in 11..13 -> "th"
            value % 10 == 1 -> "st"
            value % 10 == 2 -> "nd"
            value % 10 == 3 -> "rd"
            else -> "th"
        }
    return "$value$suffix"
}

@Composable
internal fun dayInYear(instant: String): String {
    val locale = LocalConfiguration.current.locales[0]
    return runCatching {
        val pattern =
            android.text.format.DateFormat
                .getBestDateTimePattern(locale, "dMMM")
        DateTimeFormatter.ofPattern(pattern, locale).withZone(ZoneId.systemDefault()).format(Instant.parse(instant))
    }.getOrDefault(instant)
}

internal fun formatDate(instant: String): String =
    runCatching {
        DateTimeFormatter
            .ofLocalizedDate(FormatStyle.MEDIUM)
            .withZone(ZoneId.systemDefault())
            .format(Instant.parse(instant))
    }.getOrDefault(instant)

private fun kindValue(
    value: Double,
    kind: String,
    units: UnitSystem,
): String =
    when (kind) {
        "distance" -> formatDistance(value, units)
        "elevation" -> formatElevation(value, units)
        "power" -> "${value.roundToInt()} W"
        else -> formatDuration(value)
    }

private fun effortValue(
    effort: BestEffortHistoryEffort,
    history: BestEffortHistory,
    units: UnitSystem,
): String = kindValue(effort.value, history.valueKind, units)

/** Pace for a run, speed for a ride, and how long a distance or a climb took. */
private fun secondaryValue(
    effort: BestEffortHistoryEffort,
    history: BestEffortHistory,
    units: UnitSystem,
): String? =
    when (history.valueKind) {
        "duration" -> {
            history.distance?.takeIf { effort.value > 0 }?.let { distance ->
                if (history.sport == "ride") {
                    formatSpeed(distance / effort.value, units)
                } else {
                    formatPace(distance / effort.value, units)
                }
            }
        }

        "distance", "elevation" -> {
            effort.elapsedTime.takeIf { it > 0 }?.let(::formatDuration)
        }

        else -> {
            null
        }
    }
