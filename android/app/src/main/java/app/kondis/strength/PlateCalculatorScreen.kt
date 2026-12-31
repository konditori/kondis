package app.kondis.strength

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.FitnessCenter
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.LockOpen
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.graphics.toColorInt
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.ActionErrorText
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.KondisTextButton
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import kotlinx.coroutines.delay

/** Where the calculator is: the calculator itself (null), the list of gyms, or one gym being edited. */
internal const val GYMS_PAGE = "gyms"
internal const val GYM_PAGE = "gym:"

/**
 * StrengthLog's plate calculator for one set, full screen over the workout: the loaded end of the bar, a summary of
 * the bar, plates and collars, and the weight, which Update set saves to the set in the calculator's unit. The
 * plates come from the active gym of that unit; the gyms are set up from here too. Changes to a gym save at once.
 */
@Composable
internal fun PlateCalculatorScreen(
    set: StrengthSet,
    exerciseBarKg: Double?,
    preferences: StrengthPreferences,
    error: ActionError?,
    onClose: () -> Unit,
    onSaveGyms: (List<Gym>) -> Unit,
    startPage: String? = null,
    startWithSetup: Boolean = false,
    onSave: (StrengthSet) -> Unit,
) {
    val gyms = preferences.gymList()
    var page by rememberSaveable(set.id) { mutableStateOf(startPage) }
    var unit by rememberSaveable(set.id) { mutableStateOf(if (set.enteredUnit == "lb") "lb" else "kg") }
    val gym = gyms.activeGym(unit)
    // A bar picked here, until the gym changes or no longer has it. Otherwise the exercise's own bar, else the gym's.
    var barChoice by rememberSaveable(set.id, gym.id) { mutableStateOf<Double?>(null) }
    val base = gymKit(gym, exerciseBarKg)
    val kit = base.copy(bar = barChoice?.takeIf { it in gym.bars } ?: base.bar)
    var value by rememberSaveable(set.id) {
        mutableStateOf(weightText(set.weightKg?.let(base::fromKg) ?: base.bar))
    }
    val weight =
        value
            .replace(',', '.')
            .toDoubleOrNull()
            ?.takeIf { it.isFinite() && kit.toKg(it) in 0.0..2000.0 }
    val save = { changed: Gym -> onSaveGyms(gyms.withGym(changed)) }

    when (val current = page) {
        GYMS_PAGE -> {
            BackHandler { page = null }
            GymListPage(
                gyms,
                error,
                onBack = { page = null },
                onOpen = { page = GYM_PAGE + it },
                onSaveGyms = onSaveGyms,
            )
        }

        null -> {
            BackHandler(onBack = onClose)
            CalculatorPage(
                kit = kit,
                gym = gym,
                gyms = gyms,
                value = value,
                weight = weight,
                error = error,
                onValue = { value = it },
                onUnit = { next ->
                    if (next != unit) {
                        value =
                            weightText(weight?.let { kit.toKg(it) }?.let { if (next == "lb") it / KG_PER_LB else it })
                        unit = next
                    }
                },
                onBar = { bar ->
                    barChoice = bar
                    save(gym.copy(bar = bar))
                },
                onSaveGym = save,
                onSaveGyms = onSaveGyms,
                onPage = { page = it },
                startWithSetup = startWithSetup,
                onClose = onClose,
                onSave = { onSave(set.copy(weightKg = weight?.let(kit::toKg), enteredUnit = unit)) },
            )
        }

        else -> {
            BackHandler { page = GYMS_PAGE }
            val edited = gyms.firstOrNull { GYM_PAGE + it.id == current }
            if (edited == null) {
                LaunchedEffect(Unit) { page = GYMS_PAGE }
            } else {
                GymEditPage(edited, gyms, error, onBack = { page = GYMS_PAGE }, onSaveGyms = onSaveGyms)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CalculatorPage(
    kit: PlateKit,
    gym: Gym,
    gyms: List<Gym>,
    value: String,
    weight: Double?,
    error: ActionError?,
    onValue: (String) -> Unit,
    onUnit: (String) -> Unit,
    onBar: (Double) -> Unit,
    onSaveGym: (Gym) -> Unit,
    onSaveGyms: (List<Gym>) -> Unit,
    onPage: (String) -> Unit,
    startWithSetup: Boolean,
    onClose: () -> Unit,
    onSave: () -> Unit,
) {
    var info by remember { mutableStateOf(false) }
    var setup by remember { mutableStateOf(startWithSetup) }
    val load = kit.loadIn(weight ?: kit.bar)
    Column(Modifier.fillMaxSize()) {
        PageBar(tr("strength_plate_calculator"), onClose) {
            IconButton(onClick = { info = true }) { Icon(Icons.Outlined.Info, tr("strength_plate_calculator_about")) }
            IconButton(onClick = { onPage(GYMS_PAGE) }) { Icon(Icons.Outlined.FitnessCenter, tr("strength_gyms")) }
        }
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .imePadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            error?.let { ActionErrorText(it) }
            Text(tr("strength_plates_each_side"), style = MaterialTheme.typography.titleMedium)
            KondisPanel(Modifier.fillMaxWidth()) {
                Box(Modifier.fillMaxWidth()) {
                    PlateStack(load, kit, Modifier.fillMaxWidth().height(200.dp).padding(12.dp))
                    IconToggleButton(
                        checked = gym.collarOn,
                        onCheckedChange = { onSaveGym(gym.copy(collarOn = it)) },
                        modifier = Modifier.align(Alignment.TopEnd),
                    ) {
                        Icon(
                            if (gym.collarOn) Icons.Outlined.Lock else Icons.Outlined.LockOpen,
                            tr("strength_collars_on_bar"),
                            tint = if (gym.collarOn) Kondis.colors.accentText else Kondis.colors.textMuted,
                        )
                    }
                }
            }
            Text(tr("strength_plates_summary"), style = MaterialTheme.typography.titleMedium)
            KondisPanel(Modifier.fillMaxWidth()) {
                Box(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        PlateSummary(load, kit)
                        if (weight != null && load.shortKg > 0) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Outlined.ErrorOutline, null, tint = Kondis.colors.danger)
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    tr(
                                        if (kit.unit == "lb") "strength_plates_short_lb" else "strength_plates_short",
                                        weightText(load.shortKg),
                                    ),
                                    color = Kondis.colors.danger,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                    IconButton(onClick = { setup = true }, modifier = Modifier.align(Alignment.TopEnd)) {
                        Icon(Icons.Outlined.Edit, tr("strength_plates_setup"))
                    }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    value,
                    { onValue(it.take(8)) },
                    Modifier.weight(1f),
                    label = {
                        Text(tr(if (kit.unit == "lb") "strength_weight_lb_label" else "strength_weight_kg_label"))
                    },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                )
                KondisButton(onClick = onSave, enabled = weight != null, modifier = Modifier.weight(1f)) {
                    Text(tr("strength_update_set"))
                }
            }
        }
    }
    if (info) {
        AlertDialog(
            onDismissRequest = { info = false },
            title = { Text(tr("strength_plate_calculator")) },
            text = { Text(tr("strength_plates_info")) },
            confirmButton = { KondisTextButton(onClick = { info = false }) { Text(tr("done")) } },
        )
    }
    if (setup) {
        ModalBottomSheet(onDismissRequest = { setup = false }, sheetState = rememberExpandedSheetState()) {
            PlateSetup(
                kit,
                gym,
                gyms,
                onBar,
                onSaveGym,
                onSaveGyms,
                onUnit,
                onEdit = {
                    setup = false
                    onPage(GYM_PAGE + gym.id)
                },
            )
        }
    }
}

/** The bar, then each plate on a side, then the collar: what to fetch, as StrengthLog's summary lists it. */
@Composable
private fun PlateSummary(
    load: PlateLoad,
    kit: PlateKit,
) {
    val unit = kit.unit
    Row(
        Modifier.fillMaxWidth().padding(end = 40.dp).horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        SummaryItem(tr("strength_bar"), "×1", "${weightText(kit.bar)} $unit") { BarGlyph() }
        if (load.perSide.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(tr("strength_plates_per_side"), fontWeight = FontWeight.SemiBold)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    load.perSide.forEach { plate ->
                        SummaryItem(null, "×${plate.count}", "${weightText(plate.weightKg)} $unit") {
                            PlateDisc(plate.weightKg, kit, 44.dp)
                        }
                    }
                }
            }
        }
        if (kit.collar > 0) {
            SummaryItem(tr("strength_collars"), "×2", "${weightText(kit.collar)} $unit") { CollarGlyph() }
        }
    }
}

@Composable
private fun SummaryItem(
    label: String?,
    count: String,
    weight: String,
    glyph: @Composable () -> Unit,
) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (label != null) Text(label, fontWeight = FontWeight.SemiBold)
        Text(count, color = Kondis.colors.textMuted)
        Box(Modifier.height(44.dp), contentAlignment = Alignment.Center) { glyph() }
        Text(weight, color = Kondis.colors.textMuted)
    }
}

/** A plate seen face on: a disc in its colour, with its weight on it. */
@Composable
internal fun PlateDisc(
    weight: Double,
    kit: PlateKit,
    size: Dp,
    label: Boolean = false,
) {
    val fill = plateFill(weight, kit)
    Box(
        Modifier
            .size(size)
            .background(fill, CircleShape)
            .border(1.dp, Kondis.colors.borderStrong, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        if (label) {
            Text(
                weightText(weight),
                color = if (fill.luminance() > 0.45f) Color(0xFF1E1E1E) else Color.White,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

@Composable
private fun BarGlyph() {
    Canvas(Modifier.size(width = 56.dp, height = 24.dp)) {
        val steel = Color(0xFFA6ABB2)
        drawRect(steel, Offset(0f, size.height * 0.4f), Size(size.width * 0.3f, size.height * 0.2f))
        drawRect(Color(0xFF686D75), Offset(size.width * 0.3f, 0f), Size(size.width * 0.1f, size.height))
        drawRect(steel, Offset(size.width * 0.4f, size.height * 0.25f), Size(size.width * 0.6f, size.height * 0.5f))
    }
}

@Composable
private fun CollarGlyph() {
    Canvas(Modifier.size(width = 24.dp, height = 36.dp)) {
        drawRoundRect(Color(0xFF8B9098), size = size, cornerRadius = CornerRadius(4.dp.toPx()))
    }
}

/** The pencil's sheet: which gym, which bar, collars on or off, how many of each plate, and the unit. */
@Composable
private fun PlateSetup(
    kit: PlateKit,
    gym: Gym,
    gyms: List<Gym>,
    onBar: (Double) -> Unit,
    onSaveGym: (Gym) -> Unit,
    onSaveGyms: (List<Gym>) -> Unit,
    onUnit: (String) -> Unit,
    onEdit: () -> Unit,
) {
    var counting by remember { mutableStateOf<GymPlate?>(null) }
    val unit = gym.unit
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        val inUnit = gyms.filter { it.unit == unit }
        if (inUnit.size > 1) {
            Text(tr("strength_gyms"), style = MaterialTheme.typography.titleMedium)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                inUnit.forEach { option ->
                    FilterChip(
                        selected = option.active,
                        onClick = { onSaveGyms(gyms.withActive(option.id)) },
                        label = { Text(gymName(option)) },
                    )
                }
            }
        }
        SectionTitle(tr("strength_bars"), onEdit)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            gym.bars.forEach { bar ->
                FilterChip(
                    selected = bar == kit.bar,
                    onClick = { onBar(bar) },
                    label = { Text(weightText(bar)) },
                )
            }
        }
        SectionTitle(tr("strength_collars"), onEdit)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(
                selected = !gym.collarOn,
                onClick = { onSaveGym(gym.copy(collarOn = false)) },
                label = { Text(tr("strength_collars_off")) },
            )
            FilterChip(
                selected = gym.collarOn,
                onClick = { onSaveGym(gym.copy(collarOn = true)) },
                label = { Text(weightWith(gym.collar, unit)) },
            )
        }
        Text(tr("strength_plates_available"), style = MaterialTheme.typography.titleMedium)
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            gym.plates.forEach { plate ->
                Column(
                    Modifier
                        .clickable(role = Role.Button) { counting = plate }
                        .semantics {
                            contentDescription =
                                listOf(weightWith(plate.weight, unit), countText(plate.count))
                                    .joinToString(", ")
                        },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    PlateDisc(plate.weight, kit, 52.dp, label = true)
                    Text(countText(plate.count), fontWeight = FontWeight.SemiBold)
                }
            }
        }
        Text(tr("strength_plates_unit"), style = MaterialTheme.typography.titleMedium)
        Text(tr("strength_plates_unit_hint"), color = Kondis.colors.textMuted)
        UnitChoice(unit, onUnit)
    }
    counting?.let { plate ->
        PlateCountDialog("${weightText(plate.weight)} $unit", plate.count, { counting = null }) { count ->
            counting = null
            onSaveGym(
                gym.copy(
                    plates =
                        gym.plates.map {
                            if (it.weight ==
                                plate.weight
                            ) {
                                it.copy(count = count)
                            } else {
                                it
                            }
                        },
                ),
            )
        }
    }
}

@Composable
private fun SectionTitle(
    title: String,
    onEdit: () -> Unit,
) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        KondisTextButton(onClick = onEdit) { Text(tr("edit")) }
    }
}

@Composable
private fun UnitChoice(
    unit: String,
    onUnit: (String) -> Unit,
) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        listOf("kg", "lb").forEachIndexed { index, option ->
            SegmentedButton(
                selected = unit == option,
                onClick = { onUnit(option) },
                shape = SegmentedButtonDefaults.itemShape(index, 2),
            ) { Text(tr(if (option == "lb") "strength_unit_lb_name" else "strength_unit_kg_name")) }
        }
    }
}

/** The gyms in each unit, the active one marked: StrengthLog's profiles. */
@Composable
private fun GymListPage(
    gyms: List<Gym>,
    error: ActionError?,
    onBack: () -> Unit,
    onOpen: (String) -> Unit,
    onSaveGyms: (List<Gym>) -> Unit,
) {
    var adding by remember { mutableStateOf(false) }
    val use = tr("strength_gym_use")
    Column(Modifier.fillMaxSize()) {
        PageBar(tr("strength_gyms"), onBack) {
            IconButton(onClick = { adding = true }) { Icon(Icons.Outlined.Add, tr("strength_gym_add")) }
        }
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            error?.let { ActionErrorText(it) }
            Text(tr("strength_gyms_hint"), color = Kondis.colors.textMuted)
            listOf("kg", "lb").forEach { unit ->
                Text(
                    tr(if (unit == "lb") "strength_unit_lb_name" else "strength_unit_kg_name"),
                    style = MaterialTheme.typography.titleMedium,
                )
                KondisPanel(Modifier.fillMaxWidth()) {
                    gyms.filter { it.unit == unit }.forEachIndexed { index, gym ->
                        if (index > 0) HorizontalDivider(color = Kondis.colors.border)
                        Row(
                            Modifier.fillMaxWidth().clickable { onOpen(gym.id) }.padding(end = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(
                                selected = gym.active,
                                onClick = { onSaveGyms(gyms.withActive(gym.id)) },
                                modifier = Modifier.semantics { contentDescription = use },
                            )
                            Column(Modifier.weight(1f)) {
                                Text(gymName(gym))
                                if (gym.active) {
                                    Text(
                                        tr("strength_gym_active"),
                                        color = Kondis.colors.textMuted,
                                        style = MaterialTheme.typography.bodySmall,
                                    )
                                }
                            }
                            Icon(
                                Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                                tr("strength_gym_edit"),
                                tint = Kondis.colors.accentText,
                            )
                        }
                    }
                }
            }
        }
    }
    if (adding) {
        AddGymDialog({ adding = false }) { name, unit ->
            adding = false
            onSaveGyms(gyms + newGym(unit, name))
        }
    }
}

/** One gym's plates, bars and collar, each change saved as it is made. */
@Composable
private fun GymEditPage(
    gym: Gym,
    gyms: List<Gym>,
    error: ActionError?,
    onBack: () -> Unit,
    onSaveGyms: (List<Gym>) -> Unit,
) {
    val unit = gym.unit
    val kit = gymKit(gym)
    val save = { changed: Gym -> onSaveGyms(gyms.withGym(changed)) }
    var name by rememberSaveable(gym.id) { mutableStateOf(gym.name.orEmpty()) }
    var collar by rememberSaveable(gym.id) { mutableStateOf(weightText(gym.collar)) }
    var counting by remember { mutableStateOf<GymPlate?>(null) }
    var colouring by remember { mutableStateOf<GymPlate?>(null) }
    var addingPlate by remember { mutableStateOf(false) }
    var addingBar by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    val colourLabel = tr("strength_plate_colour")
    val latest by rememberUpdatedState(gym)
    val latestGyms by rememberUpdatedState(gyms)

    // The name and collar typed so far, saved when they differ from the gym's.
    fun flush() {
        val weight = collar.replace(',', '.').toDoubleOrNull()?.takeIf { it in 0.0..25.0 }
        val changed = latest.copy(name = name.trim().ifEmpty { null }, collar = weight ?: latest.collar)
        if (changed != latest) onSaveGyms(latestGyms.withGym(changed))
    }
    val leave = {
        flush()
        onBack()
    }
    BackHandler(onBack = leave)
    // Typing saves once the lifter pauses, not on every key.
    LaunchedEffect(name, collar) {
        delay(600)
        flush()
    }
    Column(Modifier.fillMaxSize()) {
        PageBar(gymName(gym), leave) {
            IconButton(onClick = { deleting = true }) {
                Icon(Icons.Outlined.Delete, tr("strength_gym_delete"), tint = Kondis.colors.danger)
            }
        }
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .imePadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            error?.let { ActionErrorText(it) }
            OutlinedTextField(
                name,
                { name = it.take(60) },
                Modifier.fillMaxWidth(),
                label = { Text(tr("strength_gym_name")) },
                placeholder = { Text(gymName(gym.copy(name = null))) },
                singleLine = true,
            )
            Text(tr("strength_plates_available"), style = MaterialTheme.typography.titleMedium)
            KondisPanel(Modifier.fillMaxWidth()) {
                gym.plates.forEach { plate ->
                    Row(
                        Modifier.fillMaxWidth().clickable { counting = plate }.padding(start = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconButton(onClick = { colouring = plate }) {
                            Box(Modifier.semantics { contentDescription = colourLabel }) {
                                PlateDisc(plate.weight, kit, 28.dp)
                            }
                        }
                        Text(
                            "${weightText(plate.weight)} $unit  ${countText(plate.count)}",
                            Modifier.weight(1f),
                        )
                        IconButton(onClick = { save(gym.copy(plates = gym.plates - plate)) }) {
                            Icon(Icons.Outlined.Close, tr("strength_plate_remove"), tint = Kondis.colors.danger)
                        }
                    }
                    HorizontalDivider(color = Kondis.colors.border)
                }
                AddRow(tr("strength_plate_add")) { addingPlate = true }
            }
            Text(tr("strength_bars"), style = MaterialTheme.typography.titleMedium)
            KondisPanel(Modifier.fillMaxWidth()) {
                gym.bars.forEach { bar ->
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(weightWith(bar, unit), Modifier.weight(1f))
                        // A gym keeps one bar at least, and the bar it starts on goes only once another is picked.
                        IconButton(
                            enabled = gym.bars.size > 1,
                            onClick = {
                                val rest = gym.bars - bar
                                save(gym.copy(bars = rest, bar = if (gym.bar == bar) rest.first() else gym.bar))
                            },
                        ) {
                            Icon(
                                Icons.Outlined.Close,
                                tr("strength_bar_remove", "${weightText(bar)} $unit"),
                                tint = if (gym.bars.size > 1) Kondis.colors.danger else Kondis.colors.textMuted,
                            )
                        }
                    }
                    HorizontalDivider(color = Kondis.colors.border)
                }
                AddRow(tr("strength_bar_add")) { addingBar = true }
            }
            Text(tr("strength_collars"), style = MaterialTheme.typography.titleMedium)
            KondisPanel(Modifier.fillMaxWidth()) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(tr("strength_collars_on_bar"), Modifier.weight(1f))
                    Switch(checked = gym.collarOn, onCheckedChange = { save(gym.copy(collarOn = it)) })
                }
                OutlinedTextField(
                    collar,
                    { collar = it.take(6) },
                    Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
                    label = { Text(tr("strength_collar_weight")) },
                    suffix = { Text(unit) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                )
            }
        }
    }
    counting?.let { plate ->
        PlateCountDialog("${weightText(plate.weight)} $unit", plate.count, { counting = null }) { count ->
            counting = null
            save(gym.copy(plates = gym.plates.map { if (it.weight == plate.weight) it.copy(count = count) else it }))
        }
    }
    colouring?.let { plate ->
        PlateColourDialog(plate, kit, { colouring = null }) { color ->
            colouring = null
            save(gym.copy(plates = gym.plates.map { if (it.weight == plate.weight) it.copy(color = color) else it }))
        }
    }
    if (addingPlate) {
        AddPlateDialog(unit, { addingPlate = false }) { plate ->
            addingPlate = false
            save(
                gym.copy(
                    plates = (gym.plates.filter { it.weight != plate.weight } + plate).sortedByDescending { it.weight },
                ),
            )
        }
    }
    if (addingBar) {
        WeightDialog(tr("strength_bar_add"), unit, { addingBar = false }) { bar ->
            addingBar = false
            save(gym.copy(bars = (gym.bars + bar).distinct().sortedDescending()))
        }
    }
    if (deleting) {
        val remaining = gyms.withoutGym(gym.id)
        AlertDialog(
            onDismissRequest = { deleting = false },
            title = { Text(tr("strength_gym_delete")) },
            text = { Text(if (remaining == null) tr("strength_gym_last") else gymName(gym)) },
            confirmButton = {
                if (remaining == null) {
                    KondisTextButton(onClick = { deleting = false }) { Text(tr("done")) }
                } else {
                    KondisTextButton(onClick = {
                        deleting = false
                        onSaveGyms(remaining)
                        onBack()
                    }) { Text(tr("common_delete"), color = Kondis.colors.danger) }
                }
            },
            dismissButton = {
                if (remaining != null) KondisTextButton(onClick = { deleting = false }) { Text(tr("common_cancel")) }
            },
        )
    }
}

@Composable
private fun AddRow(
    label: String,
    onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).padding(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Add, null, tint = Kondis.colors.accentText)
        Spacer(Modifier.width(12.dp))
        Text(label, color = Kondis.colors.accentText, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun PageBar(
    title: String,
    onBack: () -> Unit,
    actions: @Composable () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 6.dp, horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, tr("close")) }
        Text(
            title,
            Modifier.weight(1f),
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
        )
        actions()
    }
}

/** How many of a plate a gym has, or no limit. */
@Composable
private fun PlateCountDialog(
    title: String,
    count: Int?,
    onClose: () -> Unit,
    onDone: (Int?) -> Unit,
) {
    var unlimited by remember { mutableStateOf(count == null) }
    var text by remember { mutableStateOf(count?.toString().orEmpty()) }
    val parsed = text.toIntOrNull()?.takeIf { it in 0..99 }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(title) },
        text = { CountFields(unlimited, text, { unlimited = it }, { text = it }) },
        confirmButton = {
            KondisTextButton(
                enabled = unlimited || parsed != null,
                onClick = { onDone(if (unlimited) null else parsed) },
            ) {
                Text(tr("done"))
            }
        },
        dismissButton = { KondisTextButton(onClick = onClose) { Text(tr("common_cancel")) } },
    )
}

@Composable
private fun CountFields(
    unlimited: Boolean,
    text: String,
    onUnlimited: (Boolean) -> Unit,
    onText: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!unlimited) {
            OutlinedTextField(
                text,
                { onText(it.filter(Char::isDigit).take(2)) },
                Modifier.fillMaxWidth(),
                label = { Text(tr("strength_plate_count")) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
            )
        }
        Row(
            Modifier.clickable(role = Role.Checkbox) { onUnlimited(!unlimited) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(checked = unlimited, onCheckedChange = null)
            Spacer(Modifier.width(8.dp))
            Text(tr("strength_plate_unlimited"))
        }
    }
}

@Composable
private fun AddPlateDialog(
    unit: String,
    onClose: () -> Unit,
    onAdd: (GymPlate) -> Unit,
) {
    var weight by remember { mutableStateOf("") }
    var unlimited by remember { mutableStateOf(true) }
    var count by remember { mutableStateOf("") }
    val parsedWeight = weight.replace(',', '.').toDoubleOrNull()?.takeIf { it > 0 && it <= 250 }
    val parsedCount = count.toIntOrNull()?.takeIf { it in 0..99 }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(tr("strength_plate_add")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                WeightField(weight, unit) { weight = it }
                CountFields(unlimited, count, { unlimited = it }, { count = it })
            }
        },
        confirmButton = {
            KondisTextButton(
                enabled = parsedWeight != null && (unlimited || parsedCount != null),
                onClick = { parsedWeight?.let { onAdd(GymPlate(it, if (unlimited) null else parsedCount)) } },
            ) { Text(tr("strength_plate_add")) }
        },
        dismissButton = { KondisTextButton(onClick = onClose) { Text(tr("common_cancel")) } },
    )
}

@Composable
private fun WeightDialog(
    title: String,
    unit: String,
    onClose: () -> Unit,
    onDone: (Double) -> Unit,
) {
    var weight by remember { mutableStateOf("") }
    val parsed = weight.replace(',', '.').toDoubleOrNull()?.takeIf { it > 0 && it <= 100 }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(title) },
        text = { WeightField(weight, unit) { weight = it } },
        confirmButton = {
            KondisTextButton(enabled = parsed != null, onClick = { parsed?.let(onDone) }) { Text(tr("done")) }
        },
        dismissButton = { KondisTextButton(onClick = onClose) { Text(tr("common_cancel")) } },
    )
}

@Composable
private fun WeightField(
    value: String,
    unit: String,
    onValue: (String) -> Unit,
) {
    OutlinedTextField(
        value,
        { onValue(it.take(6)) },
        Modifier.fillMaxWidth(),
        label = { Text(tr(if (unit == "lb") "strength_weight_lb_label" else "strength_weight_kg_label")) },
        suffix = { Text(unit) },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
        singleLine = true,
    )
}

/** A plate's colour: the usual one for its weight, or one of the palette. */
@Composable
private fun PlateColourDialog(
    plate: GymPlate,
    kit: PlateKit,
    onClose: () -> Unit,
    onPick: (String?) -> Unit,
) {
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(listOf(tr("strength_plate_colour"), weightWith(plate.weight, kit.unit)).joinToString(" · ")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(
                    Modifier.fillMaxWidth().clickable(role = Role.RadioButton) { onPick(null) },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(selected = plate.color == null, onClick = null)
                    Spacer(Modifier.width(8.dp))
                    PlateDisc(plate.weight, kit.copy(plates = kit.plates.map { it.copy(color = null) }), 28.dp)
                    Spacer(Modifier.width(8.dp))
                    Text(tr("strength_plate_colour_default"))
                }
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    PLATE_PALETTE.forEach { colour ->
                        val picked = plate.color.equals(colour, ignoreCase = true)
                        Box(
                            Modifier
                                .size(40.dp)
                                .background(parseColour(colour) ?: Color.Gray, CircleShape)
                                .border(
                                    if (picked) 3.dp else 1.dp,
                                    if (picked) Kondis.colors.accentText else Kondis.colors.borderStrong,
                                    CircleShape,
                                ).clickable(role = Role.RadioButton) { onPick(colour) }
                                .semantics { contentDescription = colour },
                        )
                    }
                }
            }
        },
        confirmButton = { KondisTextButton(onClick = onClose) { Text(tr("common_cancel")) } },
    )
}

@Composable
private fun AddGymDialog(
    onClose: () -> Unit,
    onAdd: (String?, String) -> Unit,
) {
    var name by remember { mutableStateOf("") }
    var unit by remember { mutableStateOf("kg") }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(tr("strength_gym_add")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    name,
                    { name = it.take(60) },
                    Modifier.fillMaxWidth(),
                    label = { Text(tr("strength_gym_name")) },
                    singleLine = true,
                )
                UnitChoice(unit) { unit = it }
            }
        },
        confirmButton = {
            KondisTextButton(onClick = { onAdd(name.trim().ifEmpty { null }, unit) }) { Text(tr("strength_gym_add")) }
        },
        dismissButton = { KondisTextButton(onClick = onClose) { Text(tr("common_cancel")) } },
    )
}

@Composable
internal fun gymName(gym: Gym): String =
    gym.name ?: tr(if (gym.unit == "lb") "strength_gym_default_lb" else "strength_gym_default_kg")

private fun countText(count: Int?): String = "× ${count ?: "∞"}"

/** A `#rrggbb` as a colour, or null when it is not one. */
internal fun parseColour(hex: String): Color? = runCatching { Color(hex.toColorInt()) }.getOrNull()

/** The colour a plate of [weight], in the kit's unit, is drawn in: the lifter's pick, else the IWF colour of its kilos. */
internal fun plateFill(
    weight: Double,
    kit: PlateKit,
): Color = kit.colour(weight)?.let(::parseColour) ?: iwfColour(kit.toKg(weight))

private fun iwfColour(weightKg: Double): Color =
    when {
        weightKg >= 24 -> Color(0xFFC8312B)
        weightKg >= 19 -> Color(0xFF2459B8)
        weightKg >= 14 -> Color(0xFFE5B323)
        weightKg >= 9.5 -> Color(0xFF2F8F4E)
        weightKg >= 4.5 -> Color(0xFFF2F2EE)
        weightKg >= 2.2 -> Color(0xFF3A3D42)
        else -> Color(0xFFA6ABB2)
    }

/**
 * One end of the bar seen from the side, in millimetres to the IWF drawing: a short piece of the shaft, the
 * collar, then the sleeve at its full length (415 mm, or 320 mm on a 15 kg bar) with the plates and, when
 * there are any, a spring clip, or the gym's collar when it is on. Plates are in the kit's unit, sized by their
 * kilos and coloured as the lifter set them.
 */
@Composable
internal fun PlateStack(
    load: PlateLoad,
    kit: PlateKit,
    modifier: Modifier,
) {
    val plates = load.perSide.flatMap { plate -> List(plate.count) { plate.weightKg } }
    val fills = plates.distinct().associateWith { plateFill(it, kit) }
    Canvas(modifier) {
        val women = kit.toKg(kit.bar) <= 16
        val sleeveLength = if (women) 320f else 415f
        val shaftDiameter = if (women) 25f else 28f
        val shaft = 110f
        val collarWidth = 30f
        val gap = 3f
        val clip = if (kit.collar > 0) 60f else 40f
        val sleeveStart = shaft + collarWidth
        val platesEnd =
            sleeveStart + gap + plates.sumOf { plateWidth(kit.toKg(it)) + gap.toDouble() }.toFloat()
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
            val kilos = kit.toKg(weight)
            val diameter =
                when {
                    kilos >= 9.5 -> 450f
                    kilos >= 4.5 -> 280f
                    kilos >= 2.2 -> 225f
                    kilos >= 1.1 -> 180f
                    else -> 150f
                }
            val width = plateWidth(kilos).toFloat()
            part(fills.getValue(weight), x, width, diameter)
            x += width + gap
        }
        when {
            // The gym's collar, a heavy block, holds the plates whether there are any or not.
            kit.collar > 0 -> part(Color(0xFF8B9098), x, clip, 120f)

            // An empty bar has nothing for a spring clip to hold.
            plates.isNotEmpty() -> part(dark, x, clip, 88f)
        }
    }
}

/** Plate thickness in millimetres, matching the web drawing. */
private fun plateWidth(weightKg: Double): Double =
    when {
        weightKg >= 19 -> 68.0
        weightKg >= 9.5 -> 54.0
        weightKg >= 4.5 -> 44.0
        weightKg >= 2.2 -> 34.0
        weightKg >= 1.1 -> 29.0
        else -> 24.0
    }
