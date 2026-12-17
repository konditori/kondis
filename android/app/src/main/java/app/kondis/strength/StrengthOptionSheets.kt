package app.kondis.strength

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.ArrowDownward
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.FitnessCenter
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.kondis.ui.components.KondisTextButton
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis

private val RPE_VALUES = (12..20).map { it / 2.0 }
private val RIR_VALUES = (0..5).toList()

/**
Everything about one set, as StrengthLog lays it out: its type, whether it went to max reps or failed, how hard it
was, a comment, and moving or deleting it.
*/
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SetOptionsSheet(
    exerciseName: String,
    title: String,
    set: StrengthSet,
    scale: String,
    stats: SetStatsSection?,
    showPlates: Boolean,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onChange: (StrengthSet) -> Unit,
    onPlates: () -> Unit,
    onMove: (up: Boolean) -> Unit,
    onDelete: () -> Unit,
    onClose: () -> Unit,
) {
    var comment by remember { mutableStateOf(false) }
    // Which scale the lifter rates on. It starts from the set's value, else the scale the exercise is rated on, but
    // is kept here, so picking RPE shows its numbers before one is chosen.
    var effortScale by remember(set.id) { mutableStateOf<String?>(scale) }
    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberExpandedSheetState()) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .navigationBarsPadding()
                .padding(bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            SheetHeading(exerciseName, title, onClose)
            stats?.let { SetStatsBlock(it) }
            OptionGroup {
                Choice(
                    options = listOf("working", "warmup", "drop"),
                    selected = set.kind,
                    label = { tr("strength_type_$it") },
                    onSelect = { onChange(set.copy(kind = it)) },
                    modifier = Modifier.padding(12.dp),
                )
                Divider()
                LabelledChoice(tr("strength_effort")) {
                    Choice(
                        options = listOf("off", "max", "fail"),
                        selected =
                            when {
                                set.failed -> "fail"
                                set.maxReps -> "max"
                                else -> "off"
                            },
                        label = {
                            when (it) {
                                "max" -> tr("strength_max_reps")
                                "fail" -> tr("strength_fail")
                                else -> tr("strength_off")
                            }
                        },
                        onSelect = { onChange(set.copy(maxReps = it == "max", failed = it == "fail")) },
                    )
                }
                Divider()
                LabelledChoice(tr("strength_rpe_rir")) {
                    Choice(
                        options = listOf("off", "rpe", "rir"),
                        selected = effortScale ?: "off",
                        label = {
                            when (it) {
                                "rpe" -> tr("strength_rpe")
                                "rir" -> tr("strength_rir")
                                else -> tr("strength_off")
                            }
                        },
                        onSelect = { scale ->
                            effortScale = scale.takeUnless { it == "off" }
                            // A set is rated on one scale at a time, so switching clears the other.
                            val rpe = set.rpe.takeIf { scale == "rpe" }
                            val rir = set.rir.takeIf { scale == "rir" }
                            if (rpe != set.rpe || rir != set.rir) onChange(set.copy(rpe = rpe, rir = rir))
                        },
                    )
                }
                when (effortScale) {
                    "rpe" -> {
                        ValueChips(RPE_VALUES, set.rpe, { weightText(it) }) {
                            onChange(set.copy(rpe = if (set.rpe == it) null else it, rir = null))
                        }
                    }

                    "rir" -> {
                        ValueChips(RIR_VALUES, set.rir, { it.toString() }) {
                            onChange(set.copy(rir = if (set.rir == it) null else it, rpe = null))
                        }
                    }
                }
            }
            OptionGroup {
                OptionRow(Icons.AutoMirrored.Outlined.Notes, tr("strength_set_comment"), set.note, onClick = {
                    comment = true
                })
                if (showPlates) {
                    Divider()
                    OptionRow(Icons.Outlined.FitnessCenter, tr("strength_plates_title"), onClick = onPlates)
                }
                Divider()
                MoveRow(tr("strength_move_set"), canMoveUp, canMoveDown, onMove)
            }
            OptionGroup {
                OptionRow(Icons.Outlined.Delete, tr("strength_delete_set"), danger = true, onClick = onDelete)
            }
        }
    }
    if (comment) {
        CommentDialog(tr("strength_set_comment"), set.note, onClose = { comment = false }) {
            comment = false
            onChange(set.copy(note = it))
        }
    }
}

/** An exercise's comment, its own rest time, its place in the workout, and removing it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ExerciseOptionsSheet(
    exerciseName: String,
    block: StrengthBlock,
    warmups: String?,
    onWarmups: () -> Unit,
    defaultRestSeconds: Int,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onChange: (StrengthBlock) -> Unit,
    onMove: (up: Boolean) -> Unit,
    onRemove: () -> Unit,
    onClose: () -> Unit,
) {
    var comment by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberExpandedSheetState()) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .navigationBarsPadding()
                .padding(bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            SheetHeading(exerciseName, null, onClose)
            OptionGroup {
                warmups?.let {
                    OptionRow(WarmupIcon, it, onClick = onWarmups)
                    Divider()
                }
                OptionRow(Icons.AutoMirrored.Outlined.Notes, tr("strength_exercise_comment"), block.note, onClick = {
                    comment = true
                })
                Divider()
                val rest = block.restSeconds ?: defaultRestSeconds
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 16.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Outlined.Timer, null, tint = Kondis.colors.textMuted)
                    Column(Modifier.weight(1f).padding(start = 16.dp)) {
                        Text(tr("strength_rest_exercise"))
                        if (block.restSeconds == null) {
                            Text(
                                tr("strength_rest_default"),
                                color = Kondis.colors.textMuted,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        } else {
                            Text(
                                tr("strength_rest_reset"),
                                Modifier.clickable(role = Role.Button) { onChange(block.copy(restSeconds = null)) },
                                color = Kondis.colors.accentText,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                    KondisTextButton(onClick = {
                        onChange(block.copy(restSeconds = (rest - 15).coerceAtLeast(0)))
                    }) { Text(tr("strength_rest_less_15")) }
                    Text(
                        clock(rest.toLong()),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    KondisTextButton(onClick = {
                        onChange(block.copy(restSeconds = (rest + 15).coerceAtMost(3600)))
                    }) { Text(tr("strength_rest_more_15")) }
                }
                Divider()
                MoveRow(tr("strength_move_exercise"), canMoveUp, canMoveDown, onMove)
            }
            OptionGroup {
                OptionRow(Icons.Outlined.Delete, tr("strength_remove_exercise"), danger = true, onClick = onRemove)
            }
        }
    }
    if (comment) {
        CommentDialog(tr("strength_exercise_comment"), block.note, onClose = { comment = false }) {
            comment = false
            onChange(block.copy(note = it))
        }
    }
}

/** The lines of a set's comparison with earlier workouts, label and value, and a note when there is nothing to compare. */
internal data class SetStatsSection(
    val rows: List<Pair<String, String>>,
    val note: String?,
)

/** A set's numbers against earlier workouts: quiet rows of label and figure, as a lifter reads a log. */
@Composable
private fun SetStatsBlock(stats: SetStatsSection) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(tr("strength_stats_title"), color = Kondis.colors.textMuted, style = MaterialTheme.typography.bodyMedium)
        stats.rows.forEach { (label, value) ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                Text(
                    value,
                    style = MaterialTheme.typography.bodyLarge.copy(fontFeatureSettings = "tnum"),
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
        stats.note?.let {
            Text(it, color = Kondis.colors.textMuted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/** Edits a comment. Saving an empty one removes it. */
@Composable
internal fun CommentDialog(
    title: String,
    initial: String?,
    onClose: () -> Unit,
    onSave: (String?) -> Unit,
) {
    var text by remember { mutableStateOf(initial.orEmpty()) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(title) },
        text = {
            OutlinedTextField(
                text,
                { text = it.take(1000) },
                Modifier.fillMaxWidth(),
                placeholder = { Text(tr("strength_comment_hint")) },
                maxLines = 4,
            )
        },
        confirmButton = {
            KondisTextButton(onClick = { onSave(text.trim().ifBlank { null }) }) { Text(tr("strength_save_comment")) }
        },
        dismissButton = { KondisTextButton(onClick = onClose) { Text(tr("close")) } },
    )
}

@Composable
private fun SheetHeading(
    title: String,
    subtitle: String?,
    onClose: () -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            subtitle?.let { Text(it, color = Kondis.colors.textMuted) }
        }
        IconButton(onClick = onClose) { Icon(Icons.Outlined.Close, tr("close")) }
    }
}

@Composable
private fun OptionGroup(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(Kondis.colors.surface)
            .border(1.dp, Kondis.colors.border, MaterialTheme.shapes.medium),
        content = content,
    )
}

@Composable
private fun Divider() = HorizontalDivider(color = Kondis.colors.border)

@Composable
private fun LabelledChoice(
    label: String,
    content: @Composable () -> Unit,
) {
    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, color = Kondis.colors.textMuted, style = MaterialTheme.typography.bodyMedium)
        content()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun <T> Choice(
    options: List<T>,
    selected: T,
    label: @Composable (T) -> String,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
) {
    SingleChoiceSegmentedButtonRow(modifier.fillMaxWidth()) {
        options.forEachIndexed { index, option ->
            SegmentedButton(
                selected = option == selected,
                onClick = { if (option != selected) onSelect(option) },
                shape = SegmentedButtonDefaults.itemShape(index, options.size),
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
            ) { Text(label(option), maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
    }
}

@Composable
private fun <T> ValueChips(
    values: List<T>,
    current: T?,
    text: (T) -> String,
    onPick: (T) -> Unit,
) {
    LazyRow(
        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(values) { value ->
            val chosen = value == current
            Text(
                text(value),
                Modifier
                    .clip(CircleShape)
                    .background(if (chosen) Kondis.colors.accent else Color.Transparent)
                    .border(1.dp, if (chosen) Kondis.colors.accent else Kondis.colors.borderStrong, CircleShape)
                    .clickable(role = Role.RadioButton) { onPick(value) }
                    .semantics { selected = chosen }
                    .padding(horizontal = 14.dp, vertical = 8.dp),
                color = if (chosen) Kondis.colors.onAccent else Kondis.colors.text,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

@Composable
private fun OptionRow(
    icon: ImageVector,
    label: String,
    detail: String? = null,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    val tint = if (danger) Kondis.colors.danger else Kondis.colors.textMuted
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .heightIn(min = 56.dp)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = tint)
        Column(Modifier.weight(1f).padding(start = 16.dp)) {
            Text(label, color = if (danger) Kondis.colors.danger else Kondis.colors.text)
            detail?.let {
                Text(
                    it,
                    color = Kondis.colors.textMuted,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun MoveRow(
    label: String,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onMove: (up: Boolean) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 56.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, Modifier.weight(1f))
        IconButton(onClick = { onMove(true) }, enabled = canMoveUp) {
            Icon(Icons.Outlined.ArrowUpward, tr("strength_move_earlier"))
        }
        IconButton(onClick = { onMove(false) }, enabled = canMoveDown) {
            Icon(Icons.Outlined.ArrowDownward, tr("strength_move_later"))
        }
    }
}
