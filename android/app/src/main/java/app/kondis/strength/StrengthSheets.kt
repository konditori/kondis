package app.kondis.strength

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SheetState
import androidx.compose.material3.SheetValue
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.KondisOutlinedButton
import app.kondis.ui.components.KondisTextButton
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis

/** A modal sheet that opens fully, with no half-height stop. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun rememberExpandedSheetState(): SheetState =
    rememberBottomSheetState(
        initialValue = SheetValue.Hidden,
        enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
    )

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun StrengthPicker(
    exercises: List<StrengthExercise>,
    onClose: () -> Unit,
    onPick: (StrengthExercise, Boolean) -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var copy by rememberSaveable { mutableStateOf(true) }
    var all by rememberSaveable { mutableStateOf(false) }
    val live = exercises.filter { !it.archived }
    // Like StrengthLog, the picker opens on the exercises you log most. A search looks through all of them.
    val mostUsed =
        live
            .filter {
                it.useCount > 0
            }.sortedWith(compareByDescending<StrengthExercise> { it.useCount }.thenBy { it.name })
    val searching = query.isNotBlank()
    val visible =
        when {
            searching -> live.filter { it.name.contains(query.trim(), ignoreCase = true) }
            all || mostUsed.isEmpty() -> live
            else -> mostUsed
        }
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberExpandedSheetState(),
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
            Text(tr("strength_add_exercise"), style = MaterialTheme.typography.titleLarge)
            OutlinedTextField(query, {
                query = it
            }, Modifier.fillMaxWidth(), label = { Text(tr("strength_search_exercises")) }, singleLine = true)
            if (mostUsed.isNotEmpty() && !searching) {
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                    SegmentedButton(
                        selected = !all,
                        onClick = { all = false },
                        shape = SegmentedButtonDefaults.itemShape(0, 2),
                    ) { Text(tr("strength_most_used")) }
                    SegmentedButton(
                        selected = all,
                        onClick = { all = true },
                        shape = SegmentedButtonDefaults.itemShape(1, 2),
                    ) { Text(tr("strength_all_exercises")) }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(copy, { copy = it })
                Text(tr("strength_copy_previous"))
            }
            LazyColumn(Modifier.heightIn(max = 440.dp), contentPadding = PaddingValues(bottom = 16.dp)) {
                items(visible, key = { it.id }) { exercise ->
                    KondisTextButton(onClick = { onPick(exercise, copy) }, modifier = Modifier.fillMaxWidth()) {
                        Text(exercise.name, modifier = Modifier.fillMaxWidth())
                    }
                }
                if (visible.isEmpty()) {
                    item {
                        Text(
                            tr("strength_no_exercises", query),
                            Modifier.padding(vertical = 12.dp),
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun StrengthKeypad(
    set: StrengthSet,
    field: String,
    preferences: StrengthPreferences,
    exercise: StrengthExercise?,
    onClose: () -> Unit,
    onPlates: (StrengthSet) -> Unit,
    onSave: (StrengthSet) -> Unit,
) {
    var unit by remember(set.id) { mutableStateOf(set.enteredUnit) }
    val starting =
        when (field) {
            "weight" -> {
                (set.weightKg ?: set.targetWeightKg)?.let {
                    if (set.enteredUnit ==
                        "lb"
                    ) {
                        it / 0.45359237
                    } else {
                        it
                    }
                }
            }

            "reps" -> {
                (set.reps ?: set.targetReps)?.toDouble()
            }

            "duration" -> {
                set.durationSeconds?.toDouble()
            }

            else -> {
                set.distanceM
            }
        }
    var value by remember(set.id, field) { mutableStateOf(weightText(starting)) }
    var replace by remember(set.id, field) { mutableStateOf(true) }
    val kg = value.toDoubleOrNull()?.let { (if (unit == "lb") it * 0.45359237 else it).coerceIn(0.0, 2000.0) }
    val allowsDecimal = field == "weight" || field == "distance"
    val bar = exercise?.preference?.barKg ?: preferences.barKg
    val canShowBar = exercise?.equipment == "barbell" && field == "weight"
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberExpandedSheetState(),
    ) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(tr("strength_$field"), style = MaterialTheme.typography.titleLarge)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                if (canShowBar) {
                    KondisTextButton(
                        onClick = { onPlates(set.copy(weightKg = kg, enteredUnit = unit)) },
                        modifier = Modifier.weight(1f),
                    ) {
                        PlateStack(
                            loadPlates(kg ?: bar, bar, preferences.plates, preferences.collarKg),
                            bar,
                            Modifier.fillMaxWidth().height(38.dp),
                        )
                    }
                }
                // Until a key is pressed the value is selected, as a text field selects all on focus.
                Text(
                    value.ifBlank { "0" },
                    Modifier
                        .padding(horizontal = 12.dp)
                        .background(
                            if (replace) Kondis.colors.border else Color.Transparent,
                            MaterialTheme.shapes.small,
                        ).padding(horizontal = 6.dp),
                    style = MaterialTheme.typography.displaySmall,
                )
                if (field == "weight") {
                    KondisTextButton(onClick = {
                        unit = if (unit == "kg") "lb" else "kg"
                        value = weightText(kg?.let { if (unit == "lb") it / 0.45359237 else it })
                        replace = true
                    }) { Text(tr("strength_unit_switch", unit)) }
                }
            }
            KEYPAD_ROWS.forEach { keys ->
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    keys.forEach { key ->
                        KondisOutlinedButton(
                            modifier = Modifier.weight(1f),
                            enabled = key != "." || allowsDecimal,
                            onClick = {
                                val next =
                                    when {
                                        key == "⌫" -> if (replace) "" else value.dropLast(1)
                                        replace -> if (key == ".") "0." else key
                                        else -> value + key
                                    }
                                if (next.length <= 8 && next.count { it == '.' } <= 1) value = next
                                replace = false
                            },
                        ) { Text(key) }
                    }
                }
            }
            KondisButton(modifier = Modifier.fillMaxWidth(), onClick = {
                val changed =
                    when (field) {
                        "weight" -> set.copy(weightKg = kg, enteredUnit = unit)
                        "reps" -> set.copy(reps = value.toIntOrNull()?.coerceIn(0, 1000))
                        "duration" -> set.copy(durationSeconds = value.toIntOrNull())
                        else -> set.copy(distanceM = value.toDoubleOrNull())
                    }
                onSave(changed)
            }) { Text(tr("done")) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun StrengthPlateSheet(
    set: StrengthSet,
    bar: Double,
    preferences: StrengthPreferences,
    onClose: () -> Unit,
    onSave: (StrengthSet) -> Unit,
) {
    var value by remember(set.id) { mutableStateOf(weightText(set.weightKg ?: bar)) }
    val weight = value.replace(',', '.').toDoubleOrNull()?.takeIf { it.isFinite() && it in 0.0..2000.0 }
    val load = loadPlates(weight ?: bar, bar, preferences.plates, preferences.collarKg)
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberExpandedSheetState(),
    ) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(tr("strength_plates_title"), style = MaterialTheme.typography.headlineSmall)
            PlateStack(load, bar, Modifier.fillMaxWidth().height(112.dp))
            Text(tr("strength_plates_per_side"), color = Kondis.colors.textMuted)
            Text(
                load.perSide
                    .joinToString("  ·  ") {
                        "${it.count} × ${weightText(it.weightKg)} kg"
                    }.ifBlank { "${tr("strength_bar")} ${weightText(bar)} kg" },
            )
            if (load.shortKg >
                0
            ) {
                Text(tr("strength_plates_short", weightText(load.shortKg)), color = Kondis.colors.textMuted)
            }
            OutlinedTextField(value, {
                value = it
            }, Modifier.fillMaxWidth(), label = {
                Text(tr("strength_weight_kg_label"))
            }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), singleLine = true)
            KondisButton(modifier = Modifier.fillMaxWidth(), enabled = weight != null, onClick = {
                onSave(set.copy(weightKg = weight))
            }) { Text(tr("strength_update_set")) }
        }
    }
}

/**
 * One end of the bar seen from the side, in millimetres to the IWF drawing: a short piece of the shaft, the
 * collar, then the sleeve at its full length (415 mm, or 320 mm on a 15 kg bar) with the plates and, when
 * there are any, the clip.
 */
@Composable
private fun PlateStack(
    load: PlateLoad,
    barKg: Double,
    modifier: Modifier,
) {
    val plates = load.perSide.flatMap { plate -> List(plate.count) { plate.weightKg } }
    Canvas(modifier) {
        val women = barKg <= 15
        val sleeveLength = if (women) 320f else 415f
        val shaftDiameter = if (women) 25f else 28f
        val shaft = 110f
        val collarWidth = 30f
        val gap = 3f
        val clip = 40f
        val sleeveStart = shaft + collarWidth
        val platesEnd = sleeveStart + gap + plates.sumOf { plateWidth(it) + gap.toDouble() }.toFloat()
        val total = maxOf(sleeveStart + sleeveLength, platesEnd + clip + 10f)
        val scale = minOf(size.width / total, size.height / 490f)
        val left = (size.width - total * scale) / 2
        val mid = size.height / 2
        val steel = Color(0xFFA6ABB2)
        val dark = Color(0xFF686D75)

        fun part(
            color: Color,
            x: Float,
            width: Float,
            height: Float,
        ) = drawRect(color, Offset(left + x * scale, mid - height * scale / 2), Size(width * scale, height * scale))

        part(steel, 0f, shaft, shaftDiameter)
        part(steel, sleeveStart, total - sleeveStart, 50f)
        part(dark, shaft, collarWidth, 110f)
        var x = sleeveStart + gap
        for (weight in plates) {
            val color =
                when {
                    weight >= 25 -> Color(0xFFC8312B)
                    weight >= 20 -> Color(0xFF2459B8)
                    weight >= 15 -> Color(0xFFE5B323)
                    weight >= 10 -> Color(0xFF2F8F4E)
                    weight >= 5 -> Color(0xFFF2F2EE)
                    weight >= 2.5 -> Color(0xFF3A3D42)
                    else -> steel
                }
            val diameter =
                when {
                    weight >= 10 -> 450f
                    weight >= 5 -> 280f
                    weight >= 2.5 -> 225f
                    weight >= 1.25 -> 180f
                    else -> 150f
                }
            val width = plateWidth(weight).toFloat()
            part(color, x, width, diameter)
            x += width + gap
        }
        // An empty bar has nothing for a clip to hold.
        if (plates.isNotEmpty()) part(dark, x, clip, 88f)
    }
}

/** Plate thickness in millimetres, matching the web drawing. */
private fun plateWidth(weightKg: Double): Double =
    when {
        weightKg >= 20 -> 68.0
        weightKg >= 10 -> 54.0
        weightKg >= 5 -> 44.0
        weightKg >= 2.5 -> 34.0
        weightKg >= 1.25 -> 29.0
        else -> 24.0
    }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RestTimeSheet(
    initial: Int,
    onClose: () -> Unit,
    onSet: (Int) -> Unit,
) {
    var seconds by remember { mutableStateOf(initial) }
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberExpandedSheetState(),
    ) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(tr("strength_rest_edit"), style = MaterialTheme.typography.titleLarge)
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                KondisTextButton(
                    onClick = { seconds = (seconds - 30).coerceAtLeast(0) },
                ) { Text(tr("strength_rest_less")) }
                Text(clock(seconds.toLong()), style = MaterialTheme.typography.displaySmall)
                KondisTextButton(
                    onClick = { seconds = (seconds + 30).coerceAtMost(3600) },
                ) { Text(tr("strength_rest_more")) }
            }
            KondisButton(onClick = {
                onSet(seconds)
                onClose()
            }, modifier = Modifier.fillMaxWidth()) { Text(tr("done")) }
        }
    }
}

@Composable
internal fun StrengthFinishDialog(
    workout: StrengthWorkout,
    busy: Boolean,
    error: String?,
    onClose: () -> Unit,
    onSave: (String, String, Int?, Boolean) -> Unit,
) {
    var name by rememberSaveable(workout.id) { mutableStateOf(workout.name) }
    var notes by rememberSaveable(workout.id) { mutableStateOf(workout.notes.orEmpty()) }
    var feeling by rememberSaveable(workout.id) { mutableStateOf<Int?>(null) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    val open = workout.blocks.any { it.sets.any { set -> set.completedAt == null } }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(tr("strength_finish")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(name, { name = it.take(100) }, label = { Text(tr("name")) }, singleLine = true)
                OutlinedTextField(
                    notes,
                    { notes = it.take(4000) },
                    label = { Text(tr("strength_notes")) },
                    maxLines = 3,
                )
                Text(tr("strength_feeling"))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    (1..5).forEach { value ->
                        val chosen = feeling == value
                        KondisTextButton(
                            onClick = { feeling = if (chosen) null else value },
                            contentPadding = PaddingValues(4.dp),
                            modifier =
                                Modifier
                                    .weight(1f)
                                    .semantics { selected = chosen }
                                    .border(
                                        1.dp,
                                        if (chosen) Kondis.colors.borderStrong else Color.Transparent,
                                        MaterialTheme.shapes.small,
                                    ),
                        ) {
                            Text(value.toString(), fontWeight = if (chosen) FontWeight.SemiBold else null)
                        }
                    }
                }
                if (error != null) Text(tr(error), color = Kondis.colors.danger)
                if (choosing && open) {
                    Text(tr("strength_unchecked_prompt"))
                    KondisTextButton(enabled = !busy, onClick = {
                        onSave(name.ifBlank { workout.name }, notes, feeling, true)
                    }) { Text(tr("strength_complete_remaining")) }
                    KondisTextButton(enabled = !busy, onClick = {
                        onSave(name.ifBlank { workout.name }, notes, feeling, false)
                    }) { Text(tr("strength_remove_remaining")) }
                }
            }
        },
        confirmButton = {
            if (!choosing || !open) {
                KondisTextButton(enabled = !busy, onClick = {
                    if (open) choosing = true else onSave(name.ifBlank { workout.name }, notes, feeling, false)
                }) { Text(tr("strength_save_workout")) }
            }
        },
        dismissButton = { KondisTextButton(onClick = onClose) { Text(tr("strength_keep_logging")) } },
    )
}

private val KEYPAD_ROWS =
    listOf(
        listOf("1", "2", "3"),
        listOf("4", "5", "6"),
        listOf("7", "8", "9"),
        listOf(".", "0", "⌫"),
    )
