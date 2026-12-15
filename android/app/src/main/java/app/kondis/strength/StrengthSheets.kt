package app.kondis.strength

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.semantics.contentDescription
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
internal fun rememberExpandedSheetState(): SheetState =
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

private val KEYPAD_SHAPE = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp)

@Composable
internal fun StrengthKeypad(
    set: StrengthSet,
    field: String,
    preferences: StrengthPreferences,
    exercise: StrengthExercise?,
    onPlates: (StrengthSet) -> Unit,
    modifier: Modifier = Modifier,
    onDraft: (StrengthSet?) -> Unit = {},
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
    val changed = {
        when (field) {
            "weight" -> set.copy(weightKg = kg, enteredUnit = unit)
            "reps" -> set.copy(reps = value.toIntOrNull()?.coerceIn(0, 1000))
            "duration" -> set.copy(durationSeconds = value.toIntOrNull())
            else -> set.copy(distanceM = value.toDoubleOrNull())
        }
    }
    // What a tap on another value saves: anything typed, nothing while the old value is still selected.
    LaunchedEffect(set.id, field, value, unit, replace) {
        onDraft(
            if (replace &&
                unit == set.enteredUnit
            ) {
                null
            } else {
                changed()
            },
        )
    }
    // Docked under the workout, as StrengthLog's keypad: no scrim, so the list above stays live and scrolls.
    Column(
        modifier
            .fillMaxWidth()
            .background(Kondis.colors.raised, KEYPAD_SHAPE)
            .border(1.dp, Kondis.colors.border, KEYPAD_SHAPE)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // One line as in StrengthLog: the plates, the value, the unit and Done. The value being typed is
        // also marked in its row, so the keypad needs no title; back closes it without saving.
        val title = tr("strength_$field")
        Row(
            Modifier.fillMaxWidth().semantics { contentDescription = title },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (canShowBar) {
                KondisTextButton(
                    onClick = { onPlates(set.copy(weightKg = kg, enteredUnit = unit)) },
                    modifier = Modifier.weight(1f),
                ) {
                    // A set typed in pounds is loaded from a US gym's bar and plates.
                    val kit = plateKit(unit, bar, preferences)
                    PlateStack(kit.drawn(kit.load(kg)), bar, Modifier.fillMaxWidth().height(38.dp))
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
                style = MaterialTheme.typography.headlineLarge,
            )
            if (field == "weight") {
                KondisTextButton(onClick = {
                    unit = if (unit == "kg") "lb" else "kg"
                    value = weightText(kg?.let { if (unit == "lb") it / 0.45359237 else it })
                    replace = true
                }) { Text(tr("strength_unit_switch", unit)) }
            }
            if (!canShowBar) Spacer(Modifier.weight(1f))
            KondisButton(onClick = { onSave(changed()) }) { Text(tr("done")) }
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
    // Everything here is in the set's own unit: a set typed in pounds gets a US gym's bar and plates.
    val kit = plateKit(set.enteredUnit, bar, preferences)
    var value by remember(set.id) { mutableStateOf(weightText(set.weightKg?.let(kit::fromKg) ?: kit.bar)) }
    val weight =
        value
            .replace(',', '.')
            .toDoubleOrNull()
            ?.takeIf { it.isFinite() && kit.toKg(it) in 0.0..2000.0 }
    val load = loadPlates(weight ?: kit.bar, kit.bar, kit.plates, kit.collar)
    val pounds = kit.unit == "lb"
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberExpandedSheetState(),
    ) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(tr("strength_plates_title"), style = MaterialTheme.typography.headlineSmall)
            PlateStack(kit.drawn(load), bar, Modifier.fillMaxWidth().height(112.dp))
            if (pounds) Text(tr("strength_plates_lb_note"), color = Kondis.colors.textMuted)
            Text(tr("strength_plates_per_side"), color = Kondis.colors.textMuted)
            Text(
                load.perSide
                    .joinToString("  ·  ") {
                        "${it.count} × ${weightText(it.weightKg)} ${kit.unit}"
                    }.ifBlank { "${tr("strength_bar")} ${weightText(kit.bar)} ${kit.unit}" },
            )
            if (load.shortKg > 0) {
                Text(
                    tr(if (pounds) "strength_plates_short_lb" else "strength_plates_short", weightText(load.shortKg)),
                    color = Kondis.colors.textMuted,
                )
            }
            OutlinedTextField(value, {
                value = it
            }, Modifier.fillMaxWidth(), label = {
                Text(tr(if (pounds) "strength_weight_lb_label" else "strength_weight_kg_label"))
            }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), singleLine = true)
            KondisButton(modifier = Modifier.fillMaxWidth(), enabled = weight != null, onClick = {
                onSave(set.copy(weightKg = weight?.let(kit::toKg)))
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

private val KEYPAD_ROWS =
    listOf(
        listOf("1", "2", "3"),
        listOf("4", "5", "6"),
        listOf("7", "8", "9"),
        listOf(".", "0", "⌫"),
    )
