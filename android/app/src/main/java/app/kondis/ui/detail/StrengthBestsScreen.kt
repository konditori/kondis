package app.kondis.ui.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.FitnessCenter
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.EmojiEvents
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.UnitSystem
import app.kondis.strength.ExerciseDetail
import app.kondis.strength.ExerciseLift
import app.kondis.strength.ExerciseSession
import app.kondis.strength.ExerciseSessionSet
import app.kondis.strength.SetGlyph
import app.kondis.strength.clock
import app.kondis.strength.estimateIn
import app.kondis.strength.weightIn
import app.kondis.strength.weightText
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.KondisTextButton
import app.kondis.ui.components.KondisTopBar
import app.kondis.ui.components.MedalIcon
import app.kondis.ui.components.splitUnit
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.roundToInt

@Composable
internal fun StrengthBestsRoute(
    exerciseId: String?,
    units: UnitSystem,
    onBack: () -> Unit,
    onActivityClick: (String) -> Unit,
    onNavigate: (String, String) -> Unit,
    viewModel: StrengthBestsViewModel = hiltViewModel(),
) {
    LaunchedEffect(exerciseId) { viewModel.load(exerciseId) }
    val state by viewModel.state.collectAsStateWithLifecycle()
    StrengthBestsScreen(state, units, onBack, onActivityClick, onNavigate)
}

@Composable
internal fun StrengthBestsScreen(
    state: StrengthBestsUiState,
    units: UnitSystem,
    onBack: () -> Unit,
    onActivityClick: (String) -> Unit,
    onNavigate: (String, String) -> Unit,
) {
    val detail = state.detail
    val unit = units.weightUnit
    var shown by rememberSaveable(detail?.exercise?.id) { mutableIntStateOf(PAGE_SIZE) }
    // A bodyweight lift only records the added load, so an estimated max of it means nothing.
    val added = detail?.exercise?.measure == "bodyweight_reps"
    var measure by rememberSaveable(detail?.exercise?.id) { mutableStateOf(WEIGHT) }
    val byWeight = added || measure == WEIGHT
    // The chart's points, oldest first, each with the workout whose history row it belongs to.
    val charted = remember(detail, byWeight) { detail?.let { strengthPoints(it, byWeight) }.orEmpty() }
    val listState = rememberLazyListState()
    val chart = rememberProgressChartState(detail?.exercise?.id, byWeight)
    val sync = remember(detail, byWeight) { HistorySync() }
    if (detail != null) {
        val sessionIndex = remember(detail) { detail.sessions.withIndex().associate { (i, it) -> it.workoutId to i } }
        SyncChartAndList(
            sync,
            keys = remember(charted) { charted.map { it.first } },
            itemOf = { SESSIONS_KEY },
            chart = chart,
            list = listState,
            // Workouts load a page at a time. Load the next page a little before the chart reaches the last
            // one shown, so the list never stalls at the end of a page while the chart moves on.
            showRow = { index ->
                val needed = (sessionIndex[charted[index].first] ?: 0) + 1 + LOAD_AHEAD
                if (needed > shown) shown = (needed + PAGE_SIZE - 1) / PAGE_SIZE * PAGE_SIZE
            },
        )
    }
    Column(Modifier.fillMaxSize()) {
        KondisTopBar(tr("best_efforts"), onBack = onBack)
        LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(bottom = 32.dp)) {
            // Each item's place in the list, so the chart can scroll the list to the history.
            var itemIndex = 0
            item { SportSwitch(STRENGTH, onNavigate) }
            itemIndex++
            if (state.lifts.isNotEmpty()) {
                item {
                    ChoiceChips(
                        label = tr("strength_lift"),
                        choices = state.lifts.map { it.id to it.name },
                        selected = detail?.exercise?.id ?: state.picked,
                        onSelect = { onNavigate(STRENGTH, it) },
                    )
                }
                itemIndex++
            }
            state.errorMessage?.let { message ->
                item { ErrorLine(message) }
                itemIndex++
            }
            if (detail == null) {
                if (state.loading) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(top = 40.dp), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator()
                        }
                    }
                } else if (state.errorMessage == null) {
                    item { NoLifts() }
                }
                return@LazyColumn
            }
            detail.heaviest?.let { heaviest ->
                item { BestEffortSection(tr("strength_records_heading")) }
                item { RecordsPanel(detail, heaviest, added, unit, onActivityClick) }
                itemIndex += 2
            }
            if (detail.repMaxes.isNotEmpty()) {
                item { BestEffortSection(tr("strength_rep_maxes"), note = tr("strength_rep_maxes_note")) }
                item { RepRecords(detail.repMaxes, added, unit, onActivityClick) }
                itemIndex += 2
            }
            if (charted.size > 1) {
                item { ProgressHeading(byWeight, added, measure) { measure = it } }
                // As for runs, the chart pins to the top while the history scrolls under it, and the two follow
                // each other.
                stickyHeader(key = CHART_KEY) {
                    Box(
                        Modifier
                            .onSizeChanged { sync.chartHeight = it.height }
                            .background(Kondis.colors.page)
                            .padding(vertical = 8.dp),
                    ) {
                        ProgressPanel(charted.map { it.second }, byWeight, added, unit, chart)
                    }
                }
                itemIndex += 2
            }
            item { BestEffortSection(tr("strength_history")) }
            itemIndex++
            if (detail.sessions.isEmpty()) {
                item {
                    Text(
                        tr("strength_history_empty"),
                        modifier = Modifier.padding(horizontal = 20.dp),
                        style = MaterialTheme.typography.bodyMedium,
                        color = Kondis.colors.textMuted,
                    )
                }
            } else {
                sync.items[SESSIONS_KEY] = itemIndex
                item(key = SESSIONS_KEY) {
                    val estimates = detail.e1rmSeries.associate { it.workoutId to it.e1rm }
                    val panel = remember { mutableStateOf<LayoutCoordinates?>(null) }
                    KondisPanel(
                        Modifier
                            .padding(horizontal = 16.dp)
                            .fillMaxWidth()
                            .onGloballyPositioned { panel.value = it },
                    ) {
                        detail.sessions.take(shown).forEachIndexed { index, session ->
                            if (index > 0) Hairline(Modifier.padding(start = 16.dp))
                            SessionRow(
                                session,
                                estimates[session.workoutId].takeUnless { added },
                                added,
                                unit,
                                onActivityClick,
                                Modifier.historyRow(sync, session.workoutId, SESSIONS_KEY, panel),
                            )
                        }
                    }
                }
                if (detail.sessions.size > shown) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(top = 8.dp), contentAlignment = Alignment.Center) {
                            KondisTextButton(onClick = { shown += PAGE_SIZE }) { Text(tr("show_more")) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun NoLifts() {
    KondisPanel(Modifier.padding(start = 16.dp, top = 24.dp, end = 16.dp).fillMaxWidth()) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Icon(
                Icons.Outlined.FitnessCenter,
                contentDescription = null,
                tint = Kondis.colors.textMuted,
                modifier = Modifier.size(28.dp),
            )
            Text(tr("strength_no_lifts"), Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleMedium)
            Text(
                tr("strength_no_lifts_description"),
                modifier = Modifier.padding(top = 4.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = Kondis.colors.textMuted,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            )
        }
    }
}

/**
 * The heaviest lift, drawn as the loaded bar when it was a barbell, over the best and latest estimated max.
 * Each part opens the workout it came from.
 */
@Composable
private fun RecordsPanel(
    detail: ExerciseDetail,
    heaviest: ExerciseLift,
    added: Boolean,
    unit: String,
    onActivityClick: (String) -> Unit,
) {
    KondisPanel(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .openWorkout(heaviest.activityId, onActivityClick)
                .padding(start = 16.dp, top = 14.dp, end = 16.dp, bottom = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        Icons.Rounded.EmojiEvents,
                        contentDescription = null,
                        tint = Kondis.colors.medalGold,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        tr("strength_heaviest_lift"),
                        modifier = Modifier.padding(start = 6.dp),
                        style = MaterialTheme.typography.labelLarge,
                        color = Kondis.colors.medalGold,
                    )
                }
                BigWeight(weight(heaviest.weightKg, added, unit), "× ${heaviest.reps}", Modifier.padding(top = 6.dp))
                Text(
                    longDate(heaviest.achievedAt),
                    modifier = Modifier.padding(top = 4.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = Kondis.colors.textMuted,
                )
            }
            SetGlyph(
                weightKg = heaviest.weightKg,
                equipment = detail.exercise.equipment,
                barKg = detail.exercise.preference?.barKg ?: DEFAULT_BAR_KG,
                heaviestKg = heaviest.weightKg,
                height = 64.dp,
                modifier = Modifier.padding(start = 12.dp),
                unit = unit,
            )
        }
        val best = detail.bestE1rm?.takeUnless { added }
        val bestValue = best?.e1rm ?: return@KondisPanel
        val latest = detail.e1rmSeries.maxByOrNull { Instant.parse(it.startedAt) }
        Hairline()
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            EstimateCell(
                label = tr("strength_best_e1rm"),
                value = estimateIn(bestValue, unit),
                note =
                    tr(
                        "strength_from_set",
                        tr("strength_weight_times_reps", weightIn(best.weightKg, unit), best.reps),
                    ),
                date = best.achievedAt,
                modifier = Modifier.weight(1f).openWorkout(best.activityId, onActivityClick),
            )
            if (latest != null) {
                Box(Modifier.fillMaxHeight().width(1.dp).background(Kondis.colors.border))
                EstimateCell(
                    label = tr("strength_latest_e1rm"),
                    value = estimateIn(latest.e1rm, unit),
                    note = tr("strength_percent_of_best", (latest.e1rm / bestValue * 100).roundToInt()),
                    date = latest.startedAt,
                    modifier = Modifier.weight(1f).openWorkout(latest.activityId, onActivityClick),
                )
            }
        }
    }
}

/** A weight with its unit muted, and what follows it, such as "× 3", smaller still. */
@Composable
private fun BigWeight(
    value: String,
    suffix: String?,
    modifier: Modifier = Modifier,
) {
    val (number, unitText) = splitUnit(value)
    Text(
        buildAnnotatedString {
            append(number)
            val small = SpanStyle(color = Kondis.colors.textMuted, fontSize = 18.sp)
            unitText?.let { withStyle(small) { append(" $it") } }
            suffix?.let { withStyle(small.copy(color = Kondis.colors.text)) { append("  $it") } }
        },
        modifier = modifier,
        style = MaterialTheme.typography.displaySmall,
        maxLines = 1,
        softWrap = false,
    )
}

@Composable
private fun EstimateCell(
    label: String,
    value: String,
    note: String,
    date: String,
    modifier: Modifier,
) {
    Column(modifier.padding(16.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = Kondis.colors.textMuted, maxLines = 1)
        BigWeight(value, null, Modifier.padding(top = 4.dp))
        Text(note, Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodySmall, maxLines = 1)
        Text(longDate(date), style = MaterialTheme.typography.bodySmall, color = Kondis.colors.textMuted)
    }
}

/**
 * The points of the chart of estimated max, or of the heaviest weight lifted, per workout, oldest first, each
 * with its workout's id.
 */
private fun strengthPoints(
    detail: ExerciseDetail,
    byWeight: Boolean,
): List<Pair<String, ProgressPoint>> =
    if (byWeight) {
        detail.sessions.mapNotNull { session ->
            session.sets
                .filter { it.kind != "warmup" && !it.failed && (it.weightKg ?: 0.0) > 0 && (it.reps ?: 0) > 0 }
                .maxOfOrNull { it.weightKg ?: 0.0 }
                ?.let { session.workoutId to ProgressPoint(Instant.parse(session.startedAt), it) }
        }
    } else {
        detail.e1rmSeries.map { it.workoutId to ProgressPoint(Instant.parse(it.startedAt), it.e1rm) }
    }.sortedBy { it.second.at }

/** The chart's title, and the switch between weight and estimated max. A bodyweight lift only gets the weight. */
@Composable
private fun ProgressHeading(
    byWeight: Boolean,
    added: Boolean,
    measure: String,
    onMeasure: (String) -> Unit,
) {
    Row(
        Modifier.padding(start = 20.dp, top = 28.dp, end = 16.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val title = if (byWeight) tr("strength_heaviest_per_workout") else tr("strength_e1rm_label")
        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
        if (!added) MeasureSwitch(measure, onMeasure)
    }
}

@Composable
private fun ProgressPanel(
    points: List<ProgressPoint>,
    byWeight: Boolean,
    added: Boolean,
    unit: String,
    state: ProgressChartState,
) {
    val bodyweight = tr("strength_bodyweight")
    KondisPanel(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
        ProgressChart(
            points = points,
            formatValue = { if (byWeight) weightLabel(it, added, unit, bodyweight) else estimateIn(it, unit) },
            formatTick = { "${if (added) "+" else ""}${estimateIn(it, unit)}" },
            formatDate = { longDate(it.toString()) },
            modifier = Modifier.padding(16.dp),
            state = state,
        )
    }
}

@Composable
private fun MeasureSwitch(
    measure: String,
    onChange: (String) -> Unit,
) {
    val shape = MaterialTheme.shapes.small
    Row(
        Modifier
            .clip(shape)
            .background(Kondis.colors.surfaceMuted)
            .border(1.dp, Kondis.colors.border, shape)
            .padding(2.dp)
            .selectableGroup(),
    ) {
        listOf(WEIGHT to tr("strength_weight"), E1RM to tr("strength_e1rm_short")).forEach { (key, label) ->
            val selected = key == measure
            val segment = MaterialTheme.shapes.extraSmall
            Box(
                Modifier
                    .heightIn(min = 36.dp)
                    .clip(segment)
                    .then(
                        if (selected) {
                            Modifier.background(Kondis.colors.surface).border(1.dp, Kondis.colors.border, segment)
                        } else {
                            Modifier
                        },
                    ).selectable(selected = selected, role = Role.Tab) { onChange(key) }
                    .padding(horizontal = 12.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (selected) Kondis.colors.text else Kondis.colors.textMuted,
                )
            }
        }
    }
}

@Composable
private fun RepRecords(
    repMaxes: List<ExerciseLift>,
    added: Boolean,
    unit: String,
    onActivityClick: (String) -> Unit,
) {
    KondisPanel(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
        repMaxes.forEachIndexed { index, best ->
            if (index > 0) Hairline(Modifier.padding(start = 16.dp))
            Row(
                Modifier
                    .fillMaxWidth()
                    .openWorkout(best.activityId, onActivityClick)
                    .padding(start = 16.dp, top = 12.dp, end = 8.dp, bottom = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    tr("strength_rep_max", best.reps),
                    modifier = Modifier.width(56.dp),
                    style = MaterialTheme.typography.labelLarge,
                    color = Kondis.colors.textMuted,
                )
                Text(
                    weight(best.weightKg, added, unit),
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium,
                )
                Text(
                    longDate(best.achievedAt),
                    style = MaterialTheme.typography.bodyMedium,
                    color = Kondis.colors.textMuted,
                )
                RowChevron(best.activityId != null)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SessionRow(
    session: ExerciseSession,
    e1rm: Double?,
    added: Boolean,
    unit: String,
    onActivityClick: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val locale = currentLocale()
    val warmups = session.sets.count { it.kind == "warmup" }
    Row(
        modifier
            .fillMaxWidth()
            .openWorkout(session.activityId, onActivityClick)
            .padding(start = 16.dp, top = 12.dp, end = 8.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(sessionDate(session.startedAt, locale), style = MaterialTheme.typography.titleSmall)
            Text(
                session.workoutName,
                style = MaterialTheme.typography.bodySmall,
                color = Kondis.colors.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (session.records.isNotEmpty()) {
                FlowRow(
                    Modifier.padding(top = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    session.records.forEach { kind -> RecordTag(kind) }
                }
            }
            FlowRow(
                Modifier.padding(top = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                setGroups(session.sets, added, unit).forEach { group ->
                    Text(
                        buildAnnotatedString {
                            append(group.label)
                            if (group.count > 1) {
                                withStyle(SpanStyle(color = Kondis.colors.textMuted)) {
                                    append(" · ${tr("strength_sets_count", group.count)}")
                                }
                            }
                        },
                        style = MaterialTheme.typography.bodySmall,
                        textDecoration = if (group.failed) TextDecoration.LineThrough else null,
                    )
                }
                if (warmups > 0) {
                    Text(
                        tr("strength_warmups_count", warmups),
                        style = MaterialTheme.typography.bodySmall,
                        color = Kondis.colors.textMuted,
                    )
                }
            }
        }
        if (e1rm != null) {
            Column(Modifier.padding(start = 12.dp), horizontalAlignment = Alignment.End) {
                Text(estimateIn(e1rm, unit), style = MaterialTheme.typography.titleMedium)
                Text(
                    tr("strength_e1rm_short"),
                    style = MaterialTheme.typography.bodySmall,
                    color = Kondis.colors.textMuted,
                )
            }
        }
        RowChevron(session.activityId != null)
    }
}

@Composable
private fun RecordTag(kind: String) {
    val label =
        when (kind) {
            "heaviest" -> tr("strength_record_kind_heaviest")
            "e1rm" -> tr("strength_record_kind_e1rm")
            else -> tr("strength_record_kind_reps")
        }
    Row(
        Modifier
            .clip(MaterialTheme.shapes.extraSmall)
            .background(Kondis.colors.surfaceMuted)
            .padding(horizontal = 7.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        MedalIcon(tint = Kondis.colors.medalGold, modifier = Modifier.size(width = 11.dp, height = 13.dp))
        Text(
            label,
            modifier = Modifier.padding(start = 4.dp),
            style = MaterialTheme.typography.labelSmall,
            color = Kondis.colors.medalGold,
        )
    }
}

@Composable
private fun RowChevron(visible: Boolean) {
    if (visible) {
        Icon(
            Icons.Rounded.ChevronRight,
            contentDescription = null,
            tint = Kondis.colors.textMuted,
            modifier = Modifier.padding(start = 4.dp).size(20.dp),
        )
    } else {
        Spacer(Modifier.width(24.dp))
    }
}

private fun Modifier.openWorkout(
    activityId: String?,
    onActivityClick: (String) -> Unit,
): Modifier = if (activityId != null) clickable { onActivityClick(activityId) } else this

private data class SetGroup(
    val label: String,
    var count: Int,
    val failed: Boolean,
)

/** Runs of identical sets read as one line, "75 kg × 5 · 3 sets". Warm-ups are left to a count of their own. */
@Composable
private fun setGroups(
    sets: List<ExerciseSessionSet>,
    added: Boolean,
    unit: String,
): List<SetGroup> {
    val groups = mutableListOf<SetGroup>()
    sets.filter { it.kind != "warmup" }.forEach { set ->
        val label = setLabel(set, added, unit)
        val last = groups.lastOrNull()
        if (last != null && last.label == label && last.failed == set.failed) {
            last.count += 1
        } else {
            groups.add(SetGroup(label, 1, set.failed))
        }
    }
    return groups
}

@Composable
private fun setLabel(
    set: ExerciseSessionSet,
    added: Boolean,
    unit: String,
): String {
    val parts = mutableListOf<String>()
    val kg = set.weightKg
    val reps = set.reps
    when {
        kg != null && reps != null -> parts.add(tr("strength_weight_times_reps", weight(kg, added, unit), reps))
        kg != null -> parts.add(weight(kg, added, unit))
        reps != null -> parts.add(tr("strength_reps_value", reps))
    }
    set.durationSeconds?.let { parts.add(clock(it.toLong())) }
    when {
        set.rir != null -> parts.add(tr("strength_rir_value", set.rir))
        set.rpe != null -> parts.add(tr("strength_rpe_value", weightText(set.rpe)))
    }
    return parts.joinToString(" ")
}

/**
 * A weight the lifter lifted. For a bodyweight lift it is the weight added, with a plus, and [bodyweight]
 * when nothing was added, rather than "+0 kg".
 */
private fun weightLabel(
    kg: Double,
    added: Boolean,
    unit: String,
    bodyweight: String,
): String =
    when {
        !added -> weightIn(kg, unit)
        kg <= 0.0 -> bodyweight
        else -> "+${weightIn(kg, unit)}"
    }

@Composable
private fun weight(
    kg: Double,
    added: Boolean,
    unit: String,
): String = weightLabel(kg, added, unit, tr("strength_bodyweight"))

private fun longDate(instant: String): String =
    runCatching {
        DateTimeFormatter
            .ofLocalizedDate(FormatStyle.MEDIUM)
            .withZone(ZoneId.systemDefault())
            .format(Instant.parse(instant))
    }.getOrDefault(instant)

private fun sessionDate(
    instant: String,
    locale: Locale,
): String =
    runCatching {
        val at = Instant.parse(instant)
        val zone = ZoneId.systemDefault()
        val weekday = DateTimeFormatter.ofPattern("EEE", locale).withZone(zone).format(at)
        "$weekday ${DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).withZone(zone).format(at)}"
    }.getOrDefault(instant)

@Composable
private fun currentLocale(): Locale = LocalConfiguration.current.locales[0]

private const val PAGE_SIZE = 20
private const val E1RM = "e1rm"
private const val SESSIONS_KEY = "strength-sessions"
private const val LOAD_AHEAD = 8
private const val WEIGHT = "weight"
private const val DEFAULT_BAR_KG = 20.0
