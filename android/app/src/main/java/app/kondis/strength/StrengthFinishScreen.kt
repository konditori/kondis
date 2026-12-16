package app.kondis.strength

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SliderState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.kondis.model.formatDateTime
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.ActionErrorText
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.KondisTextButton
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import java.time.Instant
import kotlin.math.roundToInt

/**
The page a workout ends on, after StrengthLog's: when it ran, its name and notes, what to do with sets still open,
and four check-in questions. A question left alone is saved as unanswered.
*/
@Composable
internal fun StrengthFinishScreen(
    workout: StrengthWorkout,
    now: Instant,
    busy: Boolean,
    error: ActionError?,
    onClose: () -> Unit,
    onSave: (name: String, notes: String, checkIn: StrengthCheckIn, completeOpenSets: Boolean) -> Unit,
) {
    var name by rememberSaveable(workout.id) { mutableStateOf(workout.name) }
    var notes by rememberSaveable(workout.id) { mutableStateOf(workout.notes.orEmpty()) }
    var feeling by rememberSaveable(workout.id) { mutableStateOf<Int?>(null) }
    var sleep by rememberSaveable(workout.id) { mutableStateOf<Int?>(null) }
    var calories by rememberSaveable(workout.id) { mutableStateOf<Int?>(null) }
    var stress by rememberSaveable(workout.id) { mutableStateOf<Int?>(null) }
    var completeOpen by rememberSaveable(workout.id) { mutableStateOf(true) }
    val open = workout.blocks.sumOf { block -> block.sets.count { it.completedAt == null } }
    BackHandler(onBack = onClose)

    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(vertical = 6.dp, horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onClose) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, tr("strength_keep_logging")) }
            Text(
                tr("strength_finish_title"),
                Modifier.weight(1f),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
            )
            KondisButton(
                enabled = !busy,
                modifier = Modifier.padding(end = 8.dp),
                onClick = {
                    onSave(
                        name.trim().ifBlank { workout.name },
                        notes,
                        StrengthCheckIn(feeling, sleep, calories, stress),
                        completeOpen,
                    )
                },
            ) { Text(tr("strength_save_workout")) }
        }
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .imePadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            error?.let { ActionErrorText(it) }
            KondisPanel(Modifier.fillMaxWidth()) {
                TimeLine(tr("strength_started"), formatDateTime(workout.startedAt))
                HorizontalDivider(color = Kondis.colors.border)
                TimeLine(tr("strength_finished"), formatDateTime(now.toString()))
                HorizontalDivider(color = Kondis.colors.border)
                TimeLine(tr("strength_duration_label"), clock(workoutSeconds(workout, now)), strong = true)
            }
            OutlinedTextField(
                name,
                { name = it.take(100) },
                Modifier.fillMaxWidth(),
                label = { Text(tr("strength_workout_name")) },
                singleLine = true,
            )
            OutlinedTextField(
                notes,
                { notes = it.take(4000) },
                Modifier.fillMaxWidth(),
                label = { Text(tr("strength_notes")) },
                minLines = 2,
                maxLines = 6,
            )
            if (open > 0) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(tr("strength_open_sets", open))
                    OpenSetsChoice(completeOpen) { completeOpen = it }
                }
            }
            KondisPanel(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                    CheckInQuestion(
                        tr("strength_feeling"),
                        feeling,
                        listOf(tr("strength_scale_poor"), tr("strength_scale_normal"), tr("strength_scale_good")),
                    ) { feeling = it }
                    CheckInQuestion(
                        tr("strength_checkin_sleep"),
                        sleep,
                        listOf(tr("strength_scale_poor"), tr("strength_scale_normal"), tr("strength_scale_good")),
                    ) { sleep = it }
                    CheckInQuestion(
                        tr("strength_checkin_calories"),
                        calories,
                        listOf(
                            tr("strength_scale_deficit"),
                            tr("strength_scale_balance"),
                            tr("strength_scale_surplus"),
                        ),
                    ) { calories = it }
                    CheckInQuestion(
                        tr("strength_checkin_stress"),
                        stress,
                        listOf(tr("strength_scale_stressful"), "", tr("strength_scale_relaxed")),
                    ) { stress = it }
                }
            }
        }
    }
}

@Composable
private fun TimeLine(
    label: String,
    value: String,
    strong: Boolean = false,
) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
        Text(label, Modifier.weight(1f), color = Kondis.colors.textMuted)
        Text(value, fontWeight = if (strong) FontWeight.SemiBold else null)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun OpenSetsChoice(
    complete: Boolean,
    onChange: (Boolean) -> Unit,
) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        listOf(true, false).forEachIndexed { index, option ->
            SegmentedButton(
                selected = complete == option,
                onClick = { onChange(option) },
                shape = SegmentedButtonDefaults.itemShape(index, 2),
                icon = {},
                colors =
                    SegmentedButtonDefaults.colors(
                        activeContainerColor = Kondis.colors.accentSoft,
                        activeContentColor = Kondis.colors.text,
                        activeBorderColor = Kondis.colors.borderStrong,
                        inactiveContainerColor = Color.Transparent,
                        inactiveContentColor = Kondis.colors.textMuted,
                        inactiveBorderColor = Kondis.colors.borderStrong,
                    ),
            ) { Text(tr(if (option) "strength_open_sets_done" else "strength_open_sets_remove")) }
        }
    }
}

/**
A question answered on five stops. Until it is touched it sits quiet in the middle and counts as unanswered;
[labels] name the two ends and the middle.
*/
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CheckInQuestion(
    question: String,
    value: Int?,
    labels: List<String>,
    onChange: (Int?) -> Unit,
) {
    val answered = value != null
    val unanswered = tr("strength_checkin_unanswered")
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(question, Modifier.weight(1f), fontWeight = FontWeight.Medium)
            if (answered) {
                KondisTextButton(onClick = { onChange(null) }) { Text(tr("strength_checkin_clear")) }
            }
        }
        val state = remember { SliderState(3f, 3, 1f..5f) }
        LaunchedEffect(value) { state.value = (value ?: 3).toFloat() }
        Slider(
            state = state,
            onValueChange = { onChange(it.roundToInt().coerceIn(1, 5)) },
            modifier =
                Modifier.semantics {
                    contentDescription = question
                    if (!answered) stateDescription = unanswered
                },
            colors =
                if (answered) {
                    SliderDefaults.colors(
                        thumbColor = Kondis.colors.accent,
                        activeTrackColor = Kondis.colors.accent,
                        inactiveTrackColor = Kondis.colors.border,
                        activeTickColor = Kondis.colors.onAccent,
                        inactiveTickColor = Kondis.colors.borderStrong,
                    )
                } else {
                    SliderDefaults.colors(
                        thumbColor = Kondis.colors.borderStrong,
                        activeTrackColor = Kondis.colors.border,
                        inactiveTrackColor = Kondis.colors.border,
                        activeTickColor = Kondis.colors.borderStrong,
                        inactiveTickColor = Kondis.colors.borderStrong,
                    )
                },
        )
        Row(Modifier.fillMaxWidth()) {
            labels.forEachIndexed { index, label ->
                Text(
                    label,
                    Modifier.weight(1f),
                    color = Kondis.colors.textMuted,
                    style = MaterialTheme.typography.bodySmall,
                    textAlign =
                        when (index) {
                            0 -> TextAlign.Start
                            labels.lastIndex -> TextAlign.End
                            else -> TextAlign.Center
                        },
                )
            }
        }
    }
}
