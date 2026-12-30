package app.kondis.strength

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.animateScrollBy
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.TimerOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.UnitSystem
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.ActionErrorText
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.KondisOutlinedButton
import app.kondis.ui.components.KondisTextButton
import app.kondis.ui.components.KondisTopBar
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import kotlinx.coroutines.delay
import java.time.Clock
import java.time.Duration
import java.time.Instant
import kotlin.math.roundToInt

private val LOCATION_PERMISSIONS =
    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

/** How often, and how many times, the workout screen asks for a position the workout still lacks. */
private const val LOCATE_ATTEMPTS = 5
private const val LOCATE_RETRY_MILLIS = 120_000L

/** Approximate location is enough to say where a workout is done. */
private fun hasLocationPermission(context: Context) =
    LOCATION_PERMISSIONS.any { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }

/**
 * Strength training, opened from the Record tab: the workout in progress, or the ways to start one.
 * A workout already in progress opens straight away.
 */
@Composable
fun StrengthRoute(
    units: UnitSystem,
    onBack: () -> Unit,
    onActivityClick: (String) -> Unit,
    viewModel: StrengthViewModel = hiltViewModel(),
) {
    // On each visit, and when the app comes back to the foreground.
    LifecycleStartEffect(viewModel) {
        viewModel.setVisible(true)
        onStopOrDispose { viewModel.setVisible(false) }
    }
    val snapshot by viewModel.snapshot.collectAsStateWithLifecycle()
    val busy by viewModel.busy.collectAsStateWithLifecycle()
    val error by viewModel.error.collectAsStateWithLifecycle()
    var showWorkout by rememberSaveable { mutableStateOf(snapshot.document != null) }
    val document = snapshot.document
    val activeWorkout = showWorkout && document != null
    BackHandler(enabled = activeWorkout) { showWorkout = false }

    // The workout to start once the location prompt is answered: its routine and the workout it repeats.
    var pendingStart by rememberSaveable { mutableStateOf<Pair<String?, String?>?>(null) }
    val context = LocalContext.current
    // A workout records where it is done. The prompt comes when one starts, and it starts whatever the answer.
    val locationPrompt =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            pendingStart?.let { (routineId, repeatId) -> viewModel.start(routineId, repeatId) }
            pendingStart = null
        }

    LaunchedEffect(busy, error) { if (!busy && error?.key == "strength_start_failed") showWorkout = false }
    if (activeWorkout) {
        ActiveStrengthScreen(document, snapshot.catalog, units, busy, error, viewModel, onActivityClick)
    } else {
        StrengthHome(snapshot, busy, error, onBack) { routineId, repeatId ->
            if (document == null) {
                if (hasLocationPermission(context)) {
                    viewModel.start(routineId, repeatId)
                } else {
                    pendingStart = routineId to repeatId
                    locationPrompt.launch(LOCATION_PERMISSIONS)
                }
            }
            showWorkout = true
        }
    }
}

/** Strength training without a workout open. [onStart] opens the workout, starting one first if none is active. */
@Composable
internal fun StrengthHome(
    snapshot: StrengthSnapshot,
    busy: Boolean,
    error: ActionError?,
    onBack: () -> Unit,
    onStart: (routineId: String?, repeatId: String?) -> Unit,
) {
    val document = snapshot.document
    Column(Modifier.fillMaxSize()) {
        KondisTopBar(title = tr("record_strength"), onBack = onBack)
        StrengthHomeList(snapshot, document, busy, error, onStart)
    }
}

@Composable
private fun StrengthHomeList(
    snapshot: StrengthSnapshot,
    document: StrengthDocument?,
    busy: Boolean,
    error: ActionError?,
    onStart: (routineId: String?, repeatId: String?) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            KondisButton(
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
                onClick = { onStart(null, null) },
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
        if (document == null && snapshot.catalog.history.isNotEmpty()) {
            item {
                val recent = snapshot.catalog.history.first()
                KondisTextButton(
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { onStart(null, recent.id) },
                ) {
                    Text(tr("strength_repeat_last", recent.name))
                }
            }
        }
        error?.let { item { ActionErrorText(it) } }
        if (snapshot.catalog.routines.isNotEmpty()) {
            item {
                Text(tr("strength_routines"), style = MaterialTheme.typography.titleLarge)
            }
        }
        items(snapshot.catalog.routines, key = { it.id }) { routine ->
            KondisOutlinedButton(
                enabled = !busy && document == null,
                modifier = Modifier.fillMaxWidth(),
                onClick = { onStart(routine.id, null) },
            ) { Text(routine.name) }
        }
    }
}

/** A set's value open on the keypad. [rowBottom] is where the row's bottom was on screen when it was tapped. */
private data class SetTarget(
    val block: StrengthBlock,
    val set: StrengthSet,
    val field: String,
    val rowBottom: Float? = null,
)

@Composable
internal fun ActiveStrengthScreen(
    document: StrengthDocument,
    catalog: StrengthCatalog,
    units: UnitSystem,
    busy: Boolean,
    error: ActionError?,
    viewModel: StrengthActions,
    onActivityClick: (String) -> Unit,
    time: Clock = Clock.systemUTC(),
) {
    val workout = document.workout
    val preferences = document.context.preferences
    val records = remember(document) { localRecords(document) }
    // Read only by what shows it, so that a tick redraws a clock and not the whole workout.
    val now = remember { mutableStateOf(time.instant()) }
    var picker by rememberSaveable { mutableStateOf(false) }
    var finish by rememberSaveable { mutableStateOf(false) }
    var discard by rememberSaveable { mutableStateOf(false) }
    var target by remember { mutableStateOf<SetTarget?>(null) }
    // The keypad's unsaved value, kept when another value is tapped while it is open, as a text field keeps
    // what was typed when focus moves on.
    var draft by remember { mutableStateOf<StrengthSet?>(null) }
    var keypadTop by remember { mutableStateOf<Float?>(null) }
    val listState = rememberLazyListState()
    val density = LocalDensity.current
    var plates by remember { mutableStateOf<SetTarget?>(null) }
    val remaining =
        remember(workout.restEndsAt) {
            val end = workout.restEndsAt?.let(Instant::parse)
            derivedStateOf { end?.let { Duration.between(now.value, it).seconds + 1 }?.coerceAtLeast(0) ?: 0 }
        }
    val resting by remember(remaining) { derivedStateOf { remaining.value > 0 } }
    val restDuration =
        workout.restStartedAt?.let { start ->
            workout.restEndsAt?.let { end -> Duration.between(Instant.parse(start), Instant.parse(end)).seconds }
        } ?: 0
    // The rest timer is opt in: its bar shows when the timer is on, or while a rest set elsewhere runs.
    val restBar = preferences.restTimer || resting

    fun save(
        typed: StrengthSet,
        field: String,
    ) {
        workout.withEntry(typed, field)?.let { (block, set) -> viewModel.edit(block, set) }
    }
    val context = LocalContext.current

    LaunchedEffect(Unit) {
        while (true) {
            now.value = time.instant()
            delay(250)
        }
    }
    DisposableEffect(context, preferences.keepScreenOn) {
        val window = (context as? android.app.Activity)?.window
        if (preferences.keepScreenOn) window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onDispose { if (preferences.keepScreenOn) window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    }
    BackHandler(enabled = target != null) { target = null }
    // Where the workout is done, while this screen is open and the workout has no position: after a restart too,
    // or when the fix at the start never came. The view model sends a position once.
    LaunchedEffect(workout.id, workout.location == null) {
        if (workout.location != null) return@LaunchedEffect
        repeat(LOCATE_ATTEMPTS) {
            viewModel.locate()
            delay(LOCATE_RETRY_MILLIS)
        }
    }
    LaunchedEffect(target) {
        if (target == null) {
            draft = null
            keypadTop = null
        }
    }
    // The keypad takes the bottom of the screen, so the row being edited scrolls up to sit just above it
    // (and above the rest bar), as StrengthLog keeps the line you type into in view.
    LaunchedEffect(target?.set?.id, target?.field, keypadTop != null) {
        val bottom = target?.rowBottom ?: return@LaunchedEffect
        val top = keypadTop ?: return@LaunchedEffect
        val gap = with(density) { (if (restBar) 84.dp else 12.dp).toPx() }
        val overlap = bottom - (top - gap)
        if (overlap > 0) listState.animateScrollBy(overlap)
    }

    if (finish) {
        StrengthFinishScreen(
            workout,
            now.value,
            busy,
            error,
            onClose = { finish = false },
        ) { name, notes, checkIn, complete ->
            viewModel.finish(name, notes, checkIn, complete, onActivityClick)
        }
        return
    }
    plates?.let { current ->
        val exercise = document.context.exercises.find { it.id == current.block.exerciseId }
        PlateCalculatorScreen(
            current.set,
            exercise?.preference?.barKg,
            preferences,
            error,
            onClose = { plates = null },
            onSaveGyms = viewModel::saveGyms,
        ) { set ->
            plates = null
            save(set, current.field)
        }
        return
    }
    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(vertical = 6.dp, horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = { discard = true }) { Icon(Icons.Outlined.Close, tr("strength_discard")) }
            Column(Modifier.weight(1f)) {
                Text(workout.name, fontWeight = FontWeight.SemiBold, maxLines = 1)
                ClockText(MaterialTheme.typography.titleLarge) { workoutSeconds(workout, now.value) }
            }
            IconToggleButton(checked = preferences.restTimer, onCheckedChange = viewModel::restTimer) {
                Icon(
                    if (preferences.restTimer) Icons.Outlined.Timer else Icons.Outlined.TimerOff,
                    tr("strength_rest_timer"),
                    tint = if (preferences.restTimer) Kondis.colors.accentText else Kondis.colors.textMuted,
                )
            }
            KondisTextButton(onClick = { viewModel.pause(workout.pausedAt == null) }) {
                Text(if (workout.pausedAt == null) tr("strength_pause") else tr("strength_resume_clock"))
            }
            IconButton(onClick = {
                finish = true
            }, enabled = !busy) { Icon(Icons.Outlined.Check, tr("strength_finish"), tint = Kondis.colors.accentText) }
        }
        error?.let { ActionErrorText(it, Modifier.padding(horizontal = 16.dp)) }
        if (workout.pausedAt != null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(tr("strength_paused"), style = MaterialTheme.typography.headlineMedium)
                    ClockText { Duration.between(Instant.parse(workout.pausedAt), now.value).seconds }
                    KondisButton(onClick = { viewModel.pause(false) }) { Text(tr("strength_resume_clock")) }
                }
            }
        } else {
            Box(Modifier.weight(1f)) {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    state = listState,
                    contentPadding =
                        PaddingValues(
                            start = 12.dp,
                            end = 12.dp,
                            top = 6.dp,
                            bottom = if (restBar) 88.dp else 16.dp,
                        ),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    itemsIndexed(workout.blocks, key = { _, block -> block.id }) { index, block ->
                        val exercise = document.context.exercises.find { it.id == block.exerciseId }
                        StrengthExerciseCard(
                            block,
                            exercise,
                            records,
                            viewModel,
                            bests = document.context.bests.find { it.exerciseId == block.exerciseId },
                            preferences = preferences,
                            place = index to workout.blocks.size,
                            defaultRestSeconds = exercise?.preference?.restSeconds ?: preferences.defaultRestSeconds,
                            editing = target?.takeIf { it.block.id == block.id }?.let { it.set.id to it.field },
                            onEdit = { set, field, rowBottom ->
                                val open = target
                                val typed = draft
                                if (open != null && typed != null) save(typed, open.field)
                                draft = null
                                target = SetTarget(block, set, field, rowBottom)
                            },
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
                    // Every set checked off counts, warm-ups and failed sets too, as the finished workout will.
                    val sets = workout.blocks.flatMap { it.sets }.filter { it.completedAt != null }
                    if (sets.isNotEmpty()) {
                        item {
                            val volume = sets.sumOf { (it.weightKg ?: 0.0) * (it.reps ?: 0) }
                            // A workout in one unit totals in it; mixed units total in the lifter's own.
                            val unit =
                                sharedUnit(sets.filter { it.weightKg != null }.map { it.enteredUnit })
                                    ?: units.weightUnit
                            val load = weightIn(volume, unit)
                            Text(
                                "${tr("strength_sets_count", sets.size)} · ${tr("strength_volume")} $load",
                                Modifier.padding(horizontal = 4.dp),
                                color = Kondis.colors.textMuted,
                            )
                        }
                    }
                }
                var restSettings by remember { mutableStateOf(false) }
                if (restBar) {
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
                        KondisTextButton(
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
                            ClockText(MaterialTheme.typography.titleLarge) {
                                if (resting) remaining.value else preferences.defaultRestSeconds.toLong()
                            }
                            if (resting && restDuration > 0) {
                                LinearProgressIndicator(progress = {
                                    (1f - remaining.value.toFloat() / restDuration).coerceIn(0f, 1f)
                                }, modifier = Modifier.fillMaxWidth())
                            }
                        }
                        val restAgain = if (resting) 0 else preferences.defaultRestSeconds
                        KondisTextButton(onClick = { viewModel.rest(restAgain) }) {
                            Text(tr(if (resting) "strength_rest_stop" else "strength_rest_start"))
                        }
                    }
                }
                if (restSettings) {
                    RestTimeSheet(
                        if (resting) remaining.value.toInt() else preferences.defaultRestSeconds,
                        { restSettings = false },
                        viewModel::rest,
                    )
                }
            }
            target?.let { current ->
                val exercise = document.context.exercises.find { it.id == current.block.exerciseId }
                StrengthKeypad(
                    current.set,
                    current.field,
                    preferences,
                    exercise,
                    onPlates = { calculation ->
                        target = null
                        plates = current.copy(set = calculation)
                    },
                    modifier = Modifier.onGloballyPositioned { keypadTop = it.boundsInWindow().top },
                    onDraft = { draft = it },
                ) { changed ->
                    target = null
                    save(changed, current.field)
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
    if (discard) {
        AlertDialog(
            onDismissRequest = { discard = false },
            title = { Text(tr("strength_discard")) },
            text = { Text(tr("strength_discard_confirm")) },
            confirmButton = {
                KondisTextButton(onClick = {
                    discard = false
                    viewModel.discard()
                }) { Text(tr("strength_discard")) }
            },
            dismissButton = { KondisTextButton(onClick = { discard = false }) { Text(tr("close")) } },
        )
    }
}

/** A running clock: [seconds] may change on every tick, but the text only when it shows something else. */
@Composable
private fun ClockText(
    style: TextStyle = LocalTextStyle.current,
    seconds: () -> Long,
) {
    val shown by remember(seconds) { derivedStateOf { clock(seconds()) } }
    Text(shown, style = style)
}

@Composable
private fun StrengthExerciseCard(
    block: StrengthBlock,
    exercise: StrengthExercise?,
    records: LocalRecords,
    viewModel: StrengthActions,
    bests: StrengthBests?,
    preferences: StrengthPreferences,
    place: Pair<Int, Int>,
    defaultRestSeconds: Int,
    editing: Pair<String, String>?,
    onEdit: (StrengthSet, String, Float?) -> Unit,
    onPlates: (StrengthSet) -> Unit,
) {
    var exerciseMenu by remember { mutableStateOf(false) }
    var setMenu by remember { mutableStateOf<String?>(null) }
    val working = block.sets.filter { it.kind == "working" }
    val name = exercise?.name.orEmpty()
    Column(
        Modifier
            .fillMaxWidth()
            .background(Kondis.colors.surface, MaterialTheme.shapes.medium)
            .border(1.dp, Kondis.colors.border, MaterialTheme.shapes.medium)
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                name,
                Modifier.weight(1f),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
            )
            IconButton(
                onClick = { exerciseMenu = true },
            ) { Icon(Icons.Outlined.MoreVert, tr("strength_exercise_options")) }
        }
        block.note?.let { CommentLine(it, Modifier.padding(start = 2.dp, bottom = 4.dp)) }
        AddLine(tr("strength_add_warmup")) { viewModel.addSet(block, "warmup") }
        block.sets.forEach { set ->
            val label =
                when (set.kind) {
                    "warmup" -> ""
                    "drop" -> tr("strength_drop_abbr")
                    else -> (working.indexOf(set) + 1).toString()
                }
            StrengthSetRow(
                set,
                label,
                set.id in records.done,
                set.id in records.pending,
                exercise,
                effortScale(set, block, exercise),
                editing = editing?.takeIf { it.first == set.id }?.second,
                onEdit = onEdit,
                onCheck = { viewModel.toggle(block, set) },
                onMenu = { setMenu = set.id },
            )
        }
        AddLine(tr("strength_add_set")) { viewModel.addSet(block) }
    }
    if (exerciseMenu) {
        val warmups = planWarmups(block, exercise, preferences)
        ExerciseOptionsSheet(
            exerciseName = name,
            block = block,
            warmups = warmups?.let { tr("strength_warmups_to", weightWith(it.working, it.unit)) },
            onWarmups = {
                exerciseMenu = false
                warmups?.let { viewModel.replaceSets(block, it.remove, it.add) }
            },
            defaultRestSeconds = defaultRestSeconds,
            canMoveUp = place.first > 0,
            canMoveDown = place.first < place.second - 1,
            onChange = viewModel::editExercise,
            onMove = { up -> viewModel.moveExercise(block, up) },
            onRemove = {
                exerciseMenu = false
                viewModel.removeExercise(block.id)
            },
            onClose = { exerciseMenu = false },
        )
    }
    val open = block.sets.find { it.id == setMenu }
    if (open != null) {
        val index = block.sets.indexOf(open)
        val kind =
            when (open.kind) {
                "warmup" -> tr("strength_kind_warmup")
                "drop" -> tr("strength_kind_drop")
                else -> tr("strength_set_number", working.indexOf(open) + 1)
            }
        val values =
            listOfNotNull(
                open.weightKg?.let {
                    "${weightText(
                        if (open.enteredUnit == "lb") it / 0.45359237 else it,
                    )} ${open.enteredUnit}"
                },
                open.reps?.let { tr("strength_reps_value", it.toString()) },
            ).joinToString(" × ")
        SetOptionsSheet(
            exerciseName = name,
            title = listOf(kind, values).filter { it.isNotBlank() }.joinToString(" · "),
            set = open,
            scale = effortScale(open, block, exercise),
            stats = setStatsSection(open, exercise, bests, preferences.e1rmFormula),
            showPlates = exercise?.equipment == "barbell",
            canMoveUp = index > 0,
            canMoveDown = index < block.sets.lastIndex,
            onChange = { viewModel.edit(block, it) },
            onPlates = {
                setMenu = null
                onPlates(open)
            },
            onMove = { up -> viewModel.moveSet(block, open, up) },
            onDelete = {
                setMenu = null
                viewModel.removeSet(open.id)
            },
            onClose = { setMenu = null },
        )
    }
}

/** A comment under an exercise or a set: muted, after a note mark, as StrengthLog shows them. */
@Composable
private fun CommentLine(
    text: String,
    modifier: Modifier = Modifier,
) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Icon(
            Icons.AutoMirrored.Outlined.Notes,
            contentDescription = null,
            modifier = Modifier.size(16.dp),
            tint = Kondis.colors.textMuted,
        )
        Text(
            text,
            Modifier.padding(start = 6.dp),
            color = Kondis.colors.textMuted,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

@Composable
private fun StrengthSetRow(
    set: StrengthSet,
    label: String,
    record: Boolean,
    pendingRecord: Boolean,
    exercise: StrengthExercise?,
    scale: String,
    editing: String?,
    onEdit: (StrengthSet, String, Float?) -> Unit,
    onCheck: () -> String?,
    onMenu: () -> Unit,
) {
    // Where the row sits on screen, so the keypad can scroll it into view. Not state: it never redraws.
    val place = remember { arrayOfNulls<LayoutCoordinates>(1) }
    val edit = { field: String ->
        onEdit(set, field, place[0]?.takeIf { it.isAttached }?.boundsInWindow()?.bottom)
    }
    val done = set.completedAt != null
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
    Column(Modifier.fillMaxWidth().onGloballyPositioned { place[0] = it }) {
        Row(Modifier.fillMaxWidth().height(56.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .size(48.dp)
                    .background(fill, CircleShape)
                    .border(1.dp, outline, CircleShape)
                    .clickable(role = Role.Checkbox, onClickLabel = checkLabel) {
                        haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                        onCheck()?.let(edit)
                    }.semantics { selected = done },
                contentAlignment = Alignment.Center,
            ) {
                when {
                    record -> {
                        Text(tr("strength_pr_badge"), color = outline, fontWeight = FontWeight.SemiBold)
                    }

                    set.kind == "warmup" -> {
                        Icon(
                            WarmupIcon,
                            contentDescription = tr("strength_kind_warmup"),
                            modifier = Modifier.size(26.dp),
                            tint = Kondis.colors.text,
                        )
                    }

                    else -> {
                        Text(label, color = Kondis.colors.text, fontWeight = FontWeight.SemiBold)
                    }
                }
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
                KondisTextButton(onClick = { edit("weight") }, modifier = Modifier.weight(1f)) {
                    val shown =
                        weightText(
                            if (set.enteredUnit ==
                                "lb"
                            ) {
                                weight?.div(0.45359237)
                            } else {
                                weight
                            },
                        ).ifBlank { "0" }
                    SetValue(shown, "$shown ${set.enteredUnit}", editing == "weight")
                }
            }
            if (exercise?.measure?.endsWith("duration") == true) {
                KondisTextButton(onClick = { edit("duration") }, modifier = Modifier.weight(1f)) {
                    val time = clock(set.durationSeconds?.toLong() ?: 0)
                    SetValue(time, time, editing == "duration")
                }
                if (exercise.measure == "distance_duration") {
                    KondisTextButton(onClick = { edit("distance") }) {
                        val metres = weightText(set.distanceM).ifBlank { "0" }
                        SetValue(metres, tr("strength_value_metres", metres), editing == "distance")
                    }
                }
            } else {
                KondisTextButton(onClick = { edit("reps") }, modifier = Modifier.weight(1f)) {
                    val reps = (set.reps ?: set.targetReps ?: 0).toString()
                    Box {
                        SetValue(reps, tr("strength_reps_value", reps), editing == "reps")
                        EffortMark(set, scale, Modifier.align(Alignment.TopEnd).offset(y = (-14).dp))
                    }
                }
            }
            IconButton(onClick = onMenu) { Icon(Icons.Outlined.MoreVert, tr("strength_set_menu")) }
        }
        set.note?.let { CommentLine(it, Modifier.padding(start = 60.dp, bottom = 6.dp)) }
    }
}

/**
 * "Max" or "Fail" over a set's reps, as StrengthLog marks a set taken to the limit or past it, and how hard it was,
 * "@8" or "2 RIR". An effort the set is only meant to reach is muted, as its target weight and reps are.
 */
@Composable
private fun EffortMark(
    set: StrengthSet,
    scale: String,
    modifier: Modifier = Modifier,
) {
    val marks = mutableListOf<Pair<String, Color>>()
    when {
        set.failed -> marks.add(tr("strength_fail") to Kondis.colors.danger)
        set.maxReps -> marks.add(tr("strength_max_badge") to Kondis.colors.accentText)
    }
    val logged = effortLabel(set.rpe, set.rir)
    val target =
        set.targetRpe?.takeIf { logged == null }?.let {
            if (scale == "rir") {
                tr("strength_rir_value", weightText((10 - it).coerceAtLeast(0.0)))
            } else {
                tr("strength_rpe_value", weightText(it))
            }
        }
    logged?.let { marks.add(it to Kondis.colors.text) }
    target?.let { marks.add(it to Kondis.colors.textMuted) }
    if (marks.isEmpty()) return
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        marks.forEach { (text, color) ->
            Text(
                text,
                color = color,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

/** A logged effort as lifters write it: "@8" for RPE, "2 RIR". Null when none is logged. */
@Composable
internal fun effortLabel(
    rpe: Double?,
    rir: Int?,
): String? =
    when {
        rpe != null -> tr("strength_rpe_value", weightText(rpe))
        rir != null -> tr("strength_rir_value", rir.toString())
        else -> null
    }

/**
 * How [set] compares with the lift's earlier workouts, for the top of its options: its estimated max, with the reps
 * in reserve counted when an effort is logged, its share of the best estimate, and the most reps done before at its
 * weight or more. Null for warm-ups, lifts not done with weight and reps, and sets without both.
 */
@Composable
private fun setStatsSection(
    set: StrengthSet,
    exercise: StrengthExercise?,
    bests: StrengthBests?,
    formula: String,
): SetStatsSection? {
    if (set.kind == "warmup" || exercise?.measure != "weight_reps") return null
    val history = bests ?: StrengthBests(exercise.id)
    val weight = set.weightKg ?: set.targetWeightKg
    val stats = setStats(history, weight, set.reps ?: set.targetReps, set.rpe, set.rir, formula) ?: return null
    val unit = set.enteredUnit
    val estimate = { kg: Double -> "${(if (unit == "lb") kg / KG_PER_LB else kg).roundToInt()} $unit" }
    val newLift = history.e1rm == null && history.repsByWeight.isEmpty()
    val rows = mutableListOf<Pair<String, String>>()
    stats.e1rm?.let { rows.add(tr("strength_e1rm_short") to estimate(it)) }
    stats.effortE1rm?.let {
        val label =
            if (set.rpe != null) {
                tr("strength_stats_e1rm_rpe", weightText(set.rpe))
            } else {
                tr("strength_stats_e1rm_rir", set.rir.toString())
            }
        rows.add(label to estimate(it))
    }
    if (!newLift) {
        stats.percentOfBest?.let {
            rows.add(
                tr("strength_stats_of_best") to tr("strength_stats_percent", it.toString()),
            )
        }
        rows.add(
            tr("strength_stats_best_reps", weightIn(weight!!, unit)) to
                (stats.bestReps?.toString() ?: tr("strength_stats_none_yet")),
        )
    }
    return SetStatsSection(rows, if (newLift) tr("strength_stats_new_lift") else null)
}

/**
A set's value as StrengthLog shows it: the number large, its unit small and muted.
`label` is the localized text that contains `value`, such as "5 reps".
*/
@Composable
private fun SetValue(
    value: String,
    label: String,
    editing: Boolean = false,
) {
    val unit = Kondis.colors.textMuted
    val at = label.indexOf(value)
    // The value open on the keypad is marked in its row, as StrengthLog marks the number being typed.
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
        Modifier
            .background(if (editing) Kondis.colors.accentSoft else Color.Transparent, MaterialTheme.shapes.small)
            .padding(horizontal = 6.dp, vertical = 2.dp),
        fontSize = 13.sp,
    )
}

/** "+ Warm-up" and "+ Set", sized like StrengthLog's: a full-size plus and body-size text. */
@Composable
private fun AddLine(
    label: String,
    onClick: () -> Unit,
) {
    KondisTextButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp)) {
        Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(26.dp))
        Spacer(Modifier.size(12.dp))
        Text(label, fontSize = 18.sp)
    }
}
