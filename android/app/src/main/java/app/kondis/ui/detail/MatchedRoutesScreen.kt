package app.kondis.ui.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.UnitSystem
import app.kondis.model.displayName
import app.kondis.model.formatDuration
import app.kondis.model.formatPace
import app.kondis.model.formatSpeed
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.KondisTopBar
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import java.util.Locale

@Composable
fun MatchedRoutesRoute(
    id: String,
    units: UnitSystem,
    onBack: () -> Unit,
    onActivityClick: (String) -> Unit,
    viewModel: MatchedRoutesViewModel = hiltViewModel(),
) {
    LaunchedEffect(id) { viewModel.load(id) }
    val state by viewModel.state.collectAsStateWithLifecycle()
    MatchedRoutesScreen(state, units, onBack, onActivityClick)
}

/**
 * Every activity on the same route as this one, laid out as best efforts are: the fastest three on a record card,
 * every effort on a chart that pins to the top and follows the list, and the list grouped by year with each
 * year's best three marked. Faster means a better pace for a run and a higher speed for a ride.
 */
@Composable
fun MatchedRoutesScreen(
    state: MatchedRoutesUiState,
    units: UnitSystem,
    onBack: () -> Unit,
    onActivityClick: (String) -> Unit,
) {
    val route = remember(state.history) { MatchedRouteEfforts.of(state.history) }
    val cycling = route.cycling
    val chart = rememberProgressChartState(state.history?.sourceActivityId)
    val listState = rememberLazyListState()
    val sync = remember(state.history) { HistorySync() }
    SyncChartAndList(
        sync,
        keys = remember(route) { route.charted.map { it.activity.id } },
        itemOf = { "year-${route.charted[it].year}" },
        chart = chart,
        list = listState,
    )
    val performance = { speed: Double? -> if (cycling) formatSpeed(speed, units) else formatPace(speed, units) }
    val movingTime = { effort: RouteEffort ->
        effort.activity.metrics
            ?.let { it.movingTime ?: it.elapsedTime }
            ?.let(::formatDuration)
    }
    Column(Modifier.fillMaxSize()) {
        KondisTopBar(tr(if (cycling) "matched_rides" else "matched_runs"), onBack = onBack)
        when {
            state.loading -> {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                return@Column
            }

            state.errorMessage != null -> {
                ErrorLine(state.errorMessage)
                return@Column
            }

            route.efforts.isEmpty() -> {
                Text(
                    tr("no_matched_route_data"),
                    modifier = Modifier.padding(20.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = Kondis.colors.textMuted,
                )
                return@Column
            }
        }
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            state = listState,
            contentPadding = PaddingValues(bottom = 32.dp),
        ) {
            // Each year's place in the list is counted as items are added, so the chart can scroll the list to it.
            var itemIndex = 0
            item {
                Text(
                    tr("compare_route_activities", route.efforts.size),
                    modifier = Modifier.padding(start = 20.dp, top = 16.dp, end = 20.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = Kondis.colors.textMuted,
                )
            }
            itemIndex++
            if (route.podium.isNotEmpty()) {
                item {
                    RecordPodium(
                        route.podium.map { effort ->
                            PodiumEntry(
                                rank = effort.overallRank,
                                title =
                                    if (effort.overallRank == 1) {
                                        tr("route_pr")
                                    } else {
                                        tr("ranked_fastest_on_route", ordinal(effort.overallRank))
                                    },
                                value = performance(effort.speed),
                                secondary = movingTime(effort),
                                name = effort.activity.displayName(),
                                date = formatDate(effort.activity.startedAt),
                                activityId = effort.activity.id,
                            )
                        },
                        onActivityClick,
                    )
                }
                itemIndex++
            }
            if (route.charted.size > 1) {
                item {
                    BestEffortSection(
                        tr("progress_over_time"),
                        note = route.averageSpeed?.let { tr("average_value", performance(it)) },
                    )
                }
                // The chart pins to the top while the history scrolls under it, and the two follow each other.
                stickyHeader(key = CHART_KEY) {
                    Box(
                        Modifier
                            .onSizeChanged { sync.chartHeight = it.height }
                            .background(Kondis.colors.page)
                            .padding(vertical = 8.dp),
                    ) {
                        RouteChart(route, chart, units)
                    }
                }
                itemIndex += 2
            }
            val years = route.efforts.groupBy { it.year }.toSortedMap(compareByDescending { it })
            item { BestEffortSection(tr("effort_history")) }
            itemIndex++
            years.forEach { (year, efforts) ->
                sync.items["year-$year"] = itemIndex++
                item(key = "year-$year") {
                    val newestFirst = efforts.sortedByDescending { it.at }
                    val best = efforts.filter { it.yearRank > 0 }.minByOrNull { it.yearRank }
                    val yearItem = remember { mutableStateOf<LayoutCoordinates?>(null) }
                    Column(Modifier.onGloballyPositioned { yearItem.value = it }) {
                        YearHeader(year, performance(best?.speed))
                        KondisPanel(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
                            newestFirst.forEachIndexed { index, effort ->
                                if (index > 0) Hairline(Modifier.padding(start = 16.dp))
                                EffortHistoryRow(
                                    day = dayInYear(effort.activity.startedAt),
                                    name = effort.activity.displayName(),
                                    value = performance(effort.speed),
                                    secondary = movingTime(effort),
                                    yearRank = effort.yearRank,
                                    year = year,
                                    onClick = { onActivityClick(effort.activity.id) },
                                    modifier =
                                        Modifier.historyRow(sync, effort.activity.id, "year-$year", yearItem),
                                    tag =
                                        if (effort.activity.id == route.sourceActivityId) {
                                            tr(if (cycling) "this_ride" else "this_run")
                                        } else {
                                            null
                                        },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Every effort on the route over time, faster up, opened on the one the screen was opened from. */
@Composable
private fun RouteChart(
    route: MatchedRouteEfforts,
    chart: ProgressChartState,
    units: UnitSystem,
) {
    val cycling = route.cycling
    val points =
        remember(route, units) {
            route.charted.map { effort ->
                ProgressPoint(
                    effort.at,
                    routeChartValue(effort.speed ?: 0.0, cycling, units),
                    rank = effort.overallRank.takeIf { it in 1..3 },
                    yearRank = effort.yearRank.takeIf { it in 1..3 },
                )
            }
        }
    val opensOn = remember(route) { route.charted.indexOfFirst { it.activity.id == route.sourceActivityId } }
    val formatValue = { value: Double ->
        val speed = routeSpeed(value, cycling, units)
        if (cycling) formatSpeed(speed, units) else formatPace(speed, units)
    }
    KondisPanel(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
        ProgressChart(
            points = points,
            formatValue = formatValue,
            // A pace steps in whole minutes and reads 5:00; a speed reads as a bare number of km/h or mph.
            formatTick = { value ->
                when {
                    !cycling -> formatDuration(value)
                    value % 1.0 == 0.0 -> String.format(Locale.getDefault(), "%.0f", value)
                    else -> String.format(Locale.getDefault(), "%.1f", value)
                }
            },
            formatDate = { formatDate(it.toString()) },
            modifier = Modifier.padding(16.dp),
            higherIsBetter = cycling,
            durations = !cycling,
            state = chart,
            opensOn = opensOn.takeIf { it >= 0 },
        )
    }
}
