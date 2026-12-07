package app.kondis.strength

import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.UnitSystem
import app.kondis.model.formatDateTime
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.KondisOutlinedButton
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import kotlinx.coroutines.delay
import java.time.Duration
import java.time.Instant

@Composable
fun TrainRoute(
    units: UnitSystem,
    onActivityClick: (String) -> Unit,
    viewModel: StrengthViewModel = hiltViewModel(),
) {
    val snapshot by viewModel.snapshot.collectAsStateWithLifecycle()
    val busy by viewModel.busy.collectAsStateWithLifecycle()
    val error by viewModel.error.collectAsStateWithLifecycle()
    var showWorkout by rememberSaveable { mutableStateOf(false) }
    val document = snapshot.document
    val activeWorkout = showWorkout && document != null
    BackHandler(enabled = activeWorkout) { showWorkout = false }

    LaunchedEffect(busy, error) { if (!busy && error == "strength_start_failed") showWorkout = false }
    if (activeWorkout) {
        ActiveStrengthScreen(document, snapshot.catalog, units, busy, error, viewModel, onActivityClick)
    } else {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                Text(
                    tr("strength_train"),
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            item {
                KondisButton(
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        if (document == null) viewModel.start()
                        showWorkout = true
                    },
                ) {
                    Text(
                        if (document ==
                            null
                        ) {
                            tr("strength_start_empty")
                        } else {
                            tr("strength_resume_clock") + " · " +
                                document.workout.name
                        },
                    )
                }
            }
            error?.let { key -> item { Text(tr(key), color = Kondis.colors.danger) } }
            if (snapshot.catalog.routines.isNotEmpty()) {
                item {
                    Text(tr("strength_routines"), style = MaterialTheme.typography.titleLarge)
                }
            }
            items(snapshot.catalog.routines, key = { it.id }) { routine ->
                KondisOutlinedButton(
                    enabled = !busy && document == null,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        viewModel.start(routineId = routine.id)
                        showWorkout = true
                    },
                ) { Text(routine.name) }
            }
            item { Text(tr("strength_history"), style = MaterialTheme.typography.titleLarge) }
            if (snapshot.catalog.history.isEmpty()) {
                item {
                    Text(
                        tr("strength_history_empty"),
                        color = Kondis.colors.textMuted,
                    )
                }
            }
            items(snapshot.catalog.history, key = { it.id }) { workout ->
                val activityId = workout.activityId
                Row(
                    Modifier
                        .fillMaxWidth()
                        .background(Kondis.colors.surface, MaterialTheme.shapes.medium)
                        .clickable(enabled = activityId != null) { activityId?.let(onActivityClick) }
                        .padding(14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(workout.name, fontWeight = FontWeight.SemiBold)
                        Text(
                            formatDateTime(workout.startedAt),
                            color = Kondis.colors.textMuted,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    workout.summary?.let { Text(clock(it.durationSeconds.toLong()), color = Kondis.colors.textMuted) }
                }
            }
            if (document == null && snapshot.catalog.history.isNotEmpty()) {
                item {
                    val recent = snapshot.catalog.history.first()
                    TextButton(enabled = !busy, onClick = {
                        viewModel.start(repeatId = recent.id)
                        showWorkout = true
                    }) {
                        Text(tr("strength_repeat_last", recent.name))
                    }
                }
            }
        }
    }
}

private data class SetTarget(
    val block: StrengthBlock,
    val set: StrengthSet,
    val field: String,
)

@Composable
private fun ActiveStrengthScreen(
    document: StrengthDocument,
    catalog: StrengthCatalog,
    units: UnitSystem,
    busy: Boolean,
    error: String?,
    viewModel: StrengthViewModel,
    onActivityClick: (String) -> Unit,
) {
    val workout = document.workout
    val preferences = document.context.preferences
    val records = remember(document) { localRecords(document) }
    var now by remember { mutableStateOf(Instant.now()) }
    var picker by rememberSaveable { mutableStateOf(false) }
    var finish by rememberSaveable { mutableStateOf(false) }
    var discard by rememberSaveable { mutableStateOf(false) }
    var target by remember { mutableStateOf<SetTarget?>(null) }
    var plates by remember { mutableStateOf<SetTarget?>(null) }
    val remaining =
        workout.restEndsAt?.let { Duration.between(now, Instant.parse(it)).seconds + 1 }?.coerceAtLeast(0) ?: 0
    val restDuration =
        workout.restStartedAt?.let { start ->
            workout.restEndsAt?.let { end -> Duration.between(Instant.parse(start), Instant.parse(end)).seconds }
        } ?: 0
    val context = LocalContext.current

    LaunchedEffect(Unit) {
        while (true) {
            now = Instant.now()
            delay(250)
        }
    }
    DisposableEffect(context, preferences.keepScreenOn) {
        val window = (context as? android.app.Activity)?.window
        if (preferences.keepScreenOn) window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onDispose { if (preferences.keepScreenOn) window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    }

    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(vertical = 6.dp, horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = { discard = true }) { Icon(Icons.Outlined.Close, tr("strength_discard")) }
            Column(Modifier.weight(1f)) {
                Text(workout.name, fontWeight = FontWeight.SemiBold, maxLines = 1)
                Text(clock(workoutSeconds(workout, now)), style = MaterialTheme.typography.titleLarge)
            }
            TextButton(onClick = { viewModel.pause(workout.pausedAt == null) }) {
                Text(if (workout.pausedAt == null) tr("strength_pause") else tr("strength_resume_clock"))
            }
            IconButton(onClick = {
                finish = true
            }, enabled = !busy) { Icon(Icons.Outlined.Check, tr("strength_finish"), tint = Kondis.colors.accentText) }
        }
        if (error != null) Text(tr(error), Modifier.padding(horizontal = 16.dp), color = Kondis.colors.danger)
        if (workout.pausedAt != null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(tr("strength_paused"), style = MaterialTheme.typography.headlineMedium)
                    Text(clock(Duration.between(Instant.parse(workout.pausedAt), now).seconds))
                    KondisButton(onClick = { viewModel.pause(false) }) { Text(tr("strength_resume_clock")) }
                }
            }
        } else {
            Box(Modifier.weight(1f)) {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 88.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(workout.blocks, key = { it.id }) { block ->
                        val exercise = document.context.exercises.find { it.id == block.exerciseId }
                        val previous =
                            document.context.previous
                                .find { it.exerciseId == block.exerciseId }
                                ?.sets
                                .orEmpty()
                        StrengthExerciseCard(
                            block,
                            exercise,
                            previous,
                            records,
                            viewModel,
                            onEdit = { set, field -> target = SetTarget(block, set, field) },
                            onPlates = { set -> plates = SetTarget(block, set, "weight") },
                        )
                    }
                    item {
                        KondisOutlinedButton(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = {
                            picker =
                                true
                        }) {
                            Icon(Icons.Outlined.Add, contentDescription = null)
                            Text(tr("strength_add_exercise"))
                        }
                    }
                    val sets =
                        workout.blocks.flatMap { it.sets }.filter {
                            it.completedAt != null && !it.failed &&
                                it.kind != "warmup"
                        }
                    if (sets.isNotEmpty()) {
                        item {
                            val volume = sets.sumOf { (it.weightKg ?: 0.0) * (it.reps ?: 0) }
                            val load =
                                if (units ==
                                    UnitSystem.Imperial
                                ) {
                                    "${weightText(volume / 0.45359237)} lb"
                                } else {
                                    "${weightText(volume)} kg"
                                }
                            Text(
                                "${tr("strength_sets_count", sets.size)} · ${tr("strength_volume")} $load",
                                Modifier.padding(horizontal = 4.dp),
                                color = Kondis.colors.textMuted,
                            )
                        }
                    }
                }
                var restSettings by remember { mutableStateOf(false) }
                Row(
                    Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .padding(12.dp)
                        .background(
                            Kondis.colors.raised,
                            CircleShape,
                        ).border(1.dp, Kondis.colors.borderStrong, CircleShape)
                        .padding(horizontal = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(
                        onClick = { viewModel.rest(preferences.defaultRestSeconds) },
                    ) { Text(tr("strength_rest_restart")) }
                    Column(
                        Modifier
                            .weight(1f)
                            .clickable {
                                restSettings = true
                            }.padding(vertical = 8.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            clock(
                                if (remaining >
                                    0
                                ) {
                                    remaining
                                } else {
                                    preferences.defaultRestSeconds.toLong()
                                },
                            ),
                            style = MaterialTheme.typography.titleLarge,
                        )
                        if (remaining > 0 && restDuration > 0) {
                            LinearProgressIndicator(progress = {
                                (1f - remaining.toFloat() / restDuration).coerceIn(0f, 1f)
                            }, modifier = Modifier.fillMaxWidth())
                        }
                    }
                    TextButton(onClick = { viewModel.rest(if (remaining > 0) 0 else preferences.defaultRestSeconds) }) {
                        Text(tr(if (remaining > 0) "strength_rest_stop" else "strength_rest_start"))
                    }
                }
                if (restSettings) {
                    RestTimeSheet(
                        if (remaining >
                            0
                        ) {
                            remaining.toInt()
                        } else {
                            preferences.defaultRestSeconds
                        },
                        { restSettings = false },
                        viewModel::rest,
                    )
                }
            }
        }
    }
    if (picker) {
        StrengthPicker(catalog.exercises, onClose = { picker = false }) { exercise, copy ->
            picker = false
            viewModel.addExercise(exercise.id, copy)
        }
    }
    target?.let { current ->
        val exercise = document.context.exercises.find { it.id == current.block.exerciseId }
        StrengthKeypad(current.set, current.field, preferences, exercise, { target = null }, { calculation ->
            target = null
            plates = current.copy(set = calculation)
        }) { changed ->
            target = null
            viewModel.edit(current.block, changed)
        }
    }
    plates?.let { current ->
        val exercise = document.context.exercises.find { it.id == current.block.exerciseId }
        StrengthPlateSheet(current.set, exercise?.preference?.barKg ?: preferences.barKg, preferences, {
            plates = null
        }) { set ->
            plates = null
            viewModel.edit(current.block, set)
        }
    }
    if (finish) {
        StrengthFinishDialog(workout, busy, error, onClose = { finish = false }) { name, notes, feeling, complete ->
            viewModel.finish(name, notes, feeling, complete, onActivityClick)
        }
    }
    if (discard) {
        AlertDialog(
            onDismissRequest = { discard = false },
            title = { Text(tr("strength_discard")) },
            text = { Text(tr("strength_discard_confirm")) },
            confirmButton = {
                TextButton(onClick = {
                    discard = false
                    viewModel.discard()
                }) { Text(tr("strength_discard")) }
            },
            dismissButton = { TextButton(onClick = { discard = false }) { Text(tr("close")) } },
        )
    }
}

@Composable
private fun StrengthExerciseCard(
    block: StrengthBlock,
    exercise: StrengthExercise?,
    previous: List<PreviousStrengthSet>,
    records: LocalRecords,
    viewModel: StrengthViewModel,
    onEdit: (StrengthSet, String) -> Unit,
    onPlates: (StrengthSet) -> Unit,
) {
    var exerciseMenu by remember { mutableStateOf(false) }
    val working = block.sets.filter { it.kind == "working" }
    val history = previous.filter { it.kind == "working" }.take(4)
    Column(
        Modifier
            .fillMaxWidth()
            .background(Kondis.colors.surface, MaterialTheme.shapes.medium)
            .border(1.dp, Kondis.colors.border, MaterialTheme.shapes.medium)
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(
                    exercise?.name.orEmpty(),
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                if (history.isNotEmpty()) {
                    Text(
                        tr(
                            "strength_previous",
                            history.joinToString {
                                "${weightText(it.weightKg)}×${it.reps ?: "–"}"
                            },
                        ),
                        color = Kondis.colors.textMuted,
                    )
                }
            }
            Box {
                IconButton(
                    onClick = { exerciseMenu = true },
                ) { Icon(Icons.Outlined.MoreVert, tr("strength_exercises")) }
                DropdownMenu(expanded = exerciseMenu, onDismissRequest = { exerciseMenu = false }) {
                    DropdownMenuItem(text = { Text(tr("strength_remove_exercise")) }, onClick = {
                        exerciseMenu = false
                        viewModel.removeExercise(block.id)
                    })
                }
            }
        }
        AddLine(tr("strength_add_warmup")) { viewModel.addSet(block, "warmup") }
        block.sets.forEach { set ->
            val label =
                when (set.kind) {
                    "warmup" -> "W"
                    "drop" -> "D"
                    else -> (working.indexOf(set) + 1).toString()
                }
            StrengthSetRow(set, label, set.id in records.done, set.id in records.pending, exercise, onEdit, onPlates, {
                viewModel.toggle(block, set)?.let { onEdit(set, it) }
            }, { viewModel.edit(block, it) }, { viewModel.removeSet(set.id) })
        }
        AddLine(tr("strength_add_set")) { viewModel.addSet(block) }
    }
}

@Composable
private fun StrengthSetRow(
    set: StrengthSet,
    label: String,
    record: Boolean,
    pendingRecord: Boolean,
    exercise: StrengthExercise?,
    onEdit: (StrengthSet, String) -> Unit,
    onPlates: (StrengthSet) -> Unit,
    onCheck: () -> Unit,
    onChange: (StrengthSet) -> Unit,
    onDelete: () -> Unit,
) {
    val done = set.completedAt != null
    var menu by remember(set.id) { mutableStateOf(false) }
    val haptic = LocalHapticFeedback.current
    val checkLabel = tr(if (done) "strength_uncheck_set" else "strength_check_set")
    val outline =
        if (record) {
            Kondis.colors.medalGold
        } else if (done) {
            Kondis.colors.success
        } else {
            Kondis.colors.borderStrong
        }
    val fill =
        if (record) {
            Kondis.colors.medalGold.copy(alpha = 0.15f)
        } else if (done) {
            Kondis.colors.successSoft
        } else {
            Kondis.colors.surface
        }
    Row(Modifier.fillMaxWidth().height(56.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier
                .size(48.dp)
                .background(fill, CircleShape)
                .border(1.dp, outline, CircleShape)
                .clickable(role = Role.Checkbox, onClickLabel = checkLabel) {
                    haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                    onCheck()
                }.semantics { selected = done },
            contentAlignment = Alignment.Center,
        ) {
            Text(
                if (record) tr("strength_pr_badge") else label,
                color = if (record) outline else Kondis.colors.text,
                fontWeight = FontWeight.SemiBold,
            )
            // An open set that would be a record: the badge alone, the disc turns gold once it is done.
            if (pendingRecord) {
                Text(
                    tr("strength_pr_badge"),
                    color = Kondis.colors.medalGold,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    modifier =
                        Modifier
                            .align(Alignment.TopEnd)
                            .offset(x = 8.dp, y = (-6).dp)
                            .background(Kondis.colors.surface, RoundedCornerShape(6.dp))
                            .border(1.dp, Kondis.colors.medalGold, RoundedCornerShape(6.dp))
                            .padding(horizontal = 4.dp),
                )
            }
        }
        if (exercise?.measure !in listOf("reps", "duration", "distance_duration")) {
            val weight = set.weightKg ?: set.targetWeightKg
            TextButton(onClick = { onEdit(set, "weight") }, modifier = Modifier.weight(1f)) {
                val shown = weightText(if (set.enteredUnit == "lb") weight?.div(0.45359237) else weight).ifBlank { "0" }
                SetValue(shown, "$shown ${set.enteredUnit}")
            }
        }
        if (exercise?.measure?.endsWith("duration") == true) {
            TextButton(onClick = { onEdit(set, "duration") }, modifier = Modifier.weight(1f)) {
                Text(
                    clock(set.durationSeconds?.toLong() ?: 0),
                )
            }
            if (exercise.measure ==
                "distance_duration"
            ) {
                TextButton(
                    onClick = { onEdit(set, "distance") },
                ) {
                    val metres = weightText(set.distanceM).ifBlank { "0" }
                    SetValue(metres, tr("strength_value_metres", metres))
                }
            }
        } else {
            TextButton(
                onClick = {
                    onEdit(set, "reps")
                },
                modifier =
                    Modifier.weight(
                        1f,
                    ),
            ) {
                val reps = (set.reps ?: set.targetReps ?: 0).toString()
                SetValue(reps, tr("strength_reps_value", reps))
            }
        }
        Box {
            IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, tr("strength_set_menu")) }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                for (kind in listOf("working", "warmup", "drop")) {
                    DropdownMenuItem(text = { Text(tr("strength_kind_$kind")) }, onClick = {
                        menu = false
                        onChange(set.copy(kind = kind))
                    })
                }
                if (exercise?.equipment ==
                    "barbell"
                ) {
                    DropdownMenuItem(text = { Text(tr("strength_plates_title")) }, onClick = {
                        menu = false
                        onPlates(set)
                    })
                }
                DropdownMenuItem(text = { Text(tr("strength_failed")) }, onClick = {
                    menu = false
                    onChange(set.copy(failed = !set.failed))
                })
                DropdownMenuItem(text = { Text(tr("strength_delete_set")) }, onClick = {
                    menu = false
                    onDelete()
                })
            }
        }
    }
}

/**
A set's value as StrengthLog shows it: the number large, its unit small and muted.
`label` is the localized text that contains `value`, such as "5 reps".
*/
@Composable
private fun SetValue(
    value: String,
    label: String,
) {
    val unit = Kondis.colors.textMuted
    val at = label.indexOf(value)
    Text(
        buildAnnotatedString {
            append(label)
            addStyle(SpanStyle(color = unit), 0, label.length)
            if (at >= 0) {
                addStyle(
                    SpanStyle(color = LocalContentColor.current, fontSize = 20.sp, fontWeight = FontWeight.SemiBold),
                    at,
                    at + value.length,
                )
            }
        },
        fontSize = 13.sp,
    )
}

/** "+ Warm-up" and "+ Set", sized like StrengthLog's: a full-size plus and body-size text. */
@Composable
private fun AddLine(
    label: String,
    onClick: () -> Unit,
) {
    TextButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp)) {
        Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(26.dp))
        Spacer(Modifier.size(12.dp))
        Text(label, fontSize = 18.sp)
    }
}
