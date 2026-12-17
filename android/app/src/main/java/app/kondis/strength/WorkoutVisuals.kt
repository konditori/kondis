package app.kondis.strength

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.EmojiEvents
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.kondis.model.UnitSystem
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.MedalIcon
import app.kondis.ui.components.achievementColor
import app.kondis.ui.components.splitUnit
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import java.util.Locale
import kotlin.math.roundToInt

// The workout as it looked in the gym, matching the web's WorkoutLifts, LoggedSets, SetGlyph and LiftBadge.

/** Full competition sets of plates, so any weight a gym can load draws the way it was loaded. */
private val DRAWN_PLATES =
    listOf(25.0, 20.0, 15.0, 10.0, 5.0, 2.5, 2.0, 1.5, 1.25, 1.0, 0.5, 0.25).map {
        PlateStock(it, 20)
    }

/** A US gym's pound plates, for sets logged in pounds. */
private val DRAWN_LB_PLATES = listOf(45.0, 35.0, 25.0, 10.0, 5.0, 2.5, 1.25).map { PlateStock(it, 20) }

private const val VIEW_HEIGHT = 470f
private const val MID = VIEW_HEIGHT / 2

// Drawn to the IWF bar drawing, plates and sleeve at their real size, as the web draws it. The collar and sleeve
// are as thick on the women's bar as on the men's.
private const val COLLAR_WIDTH = 30f
private const val COLLAR_HEIGHT = 110f
private const val SLEEVE = 50f
private const val GAP = 3f

/** The sleeve's length past the collar: 415 mm on a men's bar, 320 mm on a 15 kg women's bar. */
private fun sleeveLength(barKg: Double): Float = if (barKg < 17) 320f else 415f

// Each pound plate looks like the kilo plate it stands in for: a 45 lb plate is a blue 20, a 55 a red 25.
private val LB_PLATE_LOOKS =
    mapOf(
        55.0 to 25.0,
        45.0 to 20.0,
        35.0 to 15.0,
        25.0 to 10.0,
        10.0 to 5.0,
        5.0 to 2.5,
        2.5 to 1.25,
        1.25 to 0.5,
    )

/** The kilo plate whose size and colour a plate of [weight] in pounds is drawn with. */
private fun lbPlateLooks(weight: Double): Double = LB_PLATE_LOOKS[weight] ?: (weight * KG_PER_LB)

private val Steel = Color(0xFFA6ABB2)
private val SteelDark = Color(0xFF6C7178)
private val Iron = Color(0xFF4A4E55)
private val IronOnDark = Color(0xFF8A8F96)

private data class DrawnPlate(
    val x: Float,
    val width: Float,
    val height: Float,
    val weightKg: Double,
)

private sealed interface SetDrawing {
    val viewWidth: Float

    data class Plates(
        override val viewWidth: Float,
        val plates: List<DrawnPlate>,
    ) : SetDrawing

    data object Dumbbell : SetDrawing {
        override val viewWidth = 520f
    }

    data class Column(
        val share: Float,
    ) : SetDrawing {
        override val viewWidth = 150f
    }
}

private fun setDrawing(
    weightKg: Double?,
    equipment: String?,
    barKg: Double?,
    heaviestKg: Double,
    unit: String,
): SetDrawing? {
    val kg = weightKg ?: 0.0
    if (kg <= 0) return null
    if (equipment == "dumbbell") return SetDrawing.Dumbbell
    // A set in pounds was loaded with pound plates on a 45 lb bar; each is drawn as the kilo plate it weighs.
    val pounds = unit == "lb"
    val bar = barKg?.let { if (pounds) barInLb(it) else it }
    val weight = if (pounds) kg / KG_PER_LB else kg
    if (bar != null && weight >= bar - 0.001) {
        val load = loadPlates(weight, bar, if (pounds) DRAWN_LB_PLATES else DRAWN_PLATES)
        if (load.shortKg < 0.001) {
            var x = COLLAR_WIDTH + GAP
            val plates =
                load.perSide.flatMap { plate ->
                    val looks = if (pounds) lbPlateLooks(plate.weightKg) else plate.weightKg
                    List(plate.count) {
                        val (height, width) = plateShape(looks)
                        DrawnPlate(x, width, height, looks).also { x += it.width + GAP }
                    }
                }
            // The whole sleeve, so every set of a lift is drawn on the same bar; a load too wide for it still
            // gets drawn, past the end.
            return SetDrawing.Plates(maxOf(COLLAR_WIDTH + sleeveLength(barKg), x + 40f), plates)
        }
    }
    return SetDrawing.Column(if (heaviestKg > 0) maxOf(0.18, kg / heaviestKg).toFloat() else 1f)
}

/** A plate's diameter and thickness in millimetres. Plates of 10 kg and up are full size, 450 mm. */
private fun plateShape(weightKg: Double): Pair<Float, Float> =
    when {
        weightKg >= 10 -> 450f to if (weightKg >= 20) 68f else 54f
        weightKg >= 5 -> 280f to 44f
        weightKg >= 2.5 -> 225f to 34f
        weightKg >= 1.25 -> 180f to 29f
        else -> 150f to 24f
    }

/** IWF plate colours, fill then rim. */
private fun plateColours(weightKg: Double): Pair<Color, Color> =
    when {
        weightKg >= 25 -> Color(0xFFC8312B) to Color(0xFF8E1F1A)
        weightKg >= 20 -> Color(0xFF2459B8) to Color(0xFF173C80)
        weightKg >= 15 -> Color(0xFFE5B323) to Color(0xFFA87F10)
        weightKg >= 10 -> Color(0xFF2F8F4E) to Color(0xFF1E6335)
        weightKg >= 5 -> Color(0xFFF2F2EE) to Color(0xFFA9A9A2)
        weightKg >= 2.5 -> Color(0xFF3A3D42) to Color(0xFF202226)
        else -> Color(0xFFB9BDC3) to Color(0xFF7D8289)
    }

/**
 * One set drawn the way it looked in the gym. A barbell set is the loaded end of the bar on the whole sleeve,
 * plates heaviest first and drawn to the IWF bar drawing, a dumbbell set is a dumbbell, and anything else is a
 * column as tall as its share of the lift's heaviest set. A set with no weight draws nothing.
 */
@Composable
fun SetGlyph(
    weightKg: Double?,
    equipment: String?,
    barKg: Double?,
    heaviestKg: Double,
    height: Dp,
    modifier: Modifier = Modifier,
    unit: String = "kg",
) {
    val drawing = setDrawing(weightKg, equipment, barKg, heaviestKg, unit) ?: return
    val dark = Kondis.colors.isDark
    Canvas(modifier.size(width = height * (drawing.viewWidth / VIEW_HEIGHT), height = height)) {
        val scale = size.height / VIEW_HEIGHT

        fun rect(
            color: Color,
            x: Float,
            y: Float,
            width: Float,
            height: Float,
            radius: Float,
        ) = drawRoundRect(
            color,
            Offset(x * scale, y * scale),
            Size(width * scale, height * scale),
            CornerRadius(radius * scale),
        )
        val iron = if (dark) IronOnDark else Iron
        when (drawing) {
            is SetDrawing.Plates -> {
                rect(Steel, 0f, MID - SLEEVE / 2, drawing.viewWidth, SLEEVE, 8f)
                rect(SteelDark, 0f, MID - COLLAR_HEIGHT / 2, COLLAR_WIDTH, COLLAR_HEIGHT, 8f)
                drawing.plates.forEach { plate -> drawPlate(plate, scale, dark) }
            }

            SetDrawing.Dumbbell -> {
                rect(Steel, 120f, MID - 28f, 280f, 56f, 14f)
                rect(iron, 40f, MID - 120f, 100f, 240f, 30f)
                rect(iron, 380f, MID - 120f, 100f, 240f, 30f)
            }

            is SetDrawing.Column -> {
                rect(iron, 15f, VIEW_HEIGHT - 450f * drawing.share - 10f, 120f, 450f * drawing.share, 24f)
            }
        }
    }
}

private fun DrawScope.drawPlate(
    plate: DrawnPlate,
    scale: Float,
    dark: Boolean,
) {
    val (fill, edge) = plateColours(plate.weightKg)
    // The black change plate would vanish into a dark card without a lighter rim.
    val rim = if (dark && plate.weightKg >= 2.5 && plate.weightKg < 5) IronOnDark else edge
    val topLeft = Offset(plate.x * scale, (MID - plate.height / 2) * scale)
    val size = Size(plate.width * scale, plate.height * scale)
    val radius = CornerRadius(10f * scale)
    drawRoundRect(fill, topLeft, size, radius)
    drawRoundRect(rim, topLeft, size, radius, style = Stroke(width = 10f * scale))
}

/** "2nd" or "2:a", as the web writes a rank. */
internal fun strengthOrdinal(value: Int): String {
    val lastTwo = value % 100
    if (Locale.getDefault().language == "sv") {
        return "$value:" + if (lastTwo != 11 && lastTwo != 12 && value % 10 in 1..2) "a" else "e"
    }
    val suffix =
        when {
            lastTwo in 11..13 -> "th"
            value % 10 == 1 -> "st"
            value % 10 == 2 -> "nd"
            value % 10 == 3 -> "rd"
            else -> "th"
        }
    return "$value$suffix"
}

/**
 * A trophy for a lift that set an all-time record in the workout, else a medal for a top-three heaviest set of
 * the year, coloured like the running and riding medals. With [labelled] the words show too.
 */
@Composable
fun LiftBadge(
    record: Boolean,
    yearRank: Int?,
    year: Int?,
    modifier: Modifier = Modifier,
    labelled: Boolean = false,
    size: Dp = 16.dp,
) {
    val rank = if (record) 1 else yearRank ?: return
    val label =
        when {
            record -> tr("strength_record")
            year == null -> return
            rank == 1 -> tr("strength_year_medal", year)
            else -> tr("strength_year_medal_ranked", strengthOrdinal(rank), year)
        }
    val tint = achievementColor(rank)
    Row(
        modifier.then(if (labelled) Modifier else Modifier.semantics { contentDescription = label }),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (record) {
            Icon(Icons.Rounded.EmojiEvents, contentDescription = null, tint = tint, modifier = Modifier.size(size))
        } else {
            MedalIcon(tint = tint, modifier = Modifier.size(size))
        }
        if (labelled) {
            Text(label, style = MaterialTheme.typography.labelLarge, color = Kondis.colors.text)
        }
    }
}

/** A figure with its unit in the muted colour, as the stat strip writes it. */
@Composable
private fun WeightFigure(
    value: String,
    size: Int,
) {
    val (number, unit) = splitUnit(value)
    Text(
        buildAnnotatedString {
            append(number)
            if (unit != null) {
                withStyle(
                    SpanStyle(color = Kondis.colors.textMuted, fontSize = 14.sp, fontWeight = FontWeight.Medium),
                ) {
                    append(" $unit")
                }
            }
        },
        fontSize = size.sp,
        fontWeight = FontWeight.SemiBold,
        color = Kondis.colors.text,
        maxLines = 1,
        softWrap = false,
    )
}

private data class SetRun(
    val weightKg: Double,
    val reps: List<Int>,
)

/**
 * The sets at the lift's heaviest weight, wherever they fell, so lighter sets on the way up or back down don't
 * crowd the tile: 3 × 5 at 75 kg is one drawing.
 */
private fun heaviestRun(
    sets: List<StrengthSummarySet>,
    heaviestKg: Double,
): SetRun {
    fun grams(weightKg: Double?) = ((weightKg ?: 0.0) * 1000).roundToInt()
    return SetRun(heaviestKg, sets.filter { grams(it.weightKg) == grams(heaviestKg) }.map { it.reps })
}

private fun repsCaption(reps: List<Int>): String =
    if (reps.isNotEmpty() && reps.all { it == reps[0] }) "${reps.size}×${reps[0]}" else reps.joinToString(", ")

/**
 * Each lift in a finished workout, laid out in the same three columns as the stats above it, with a drawing of
 * its heaviest weight and the sets done at it. Past [limit] lifts a line says how many more there are.
 */
@Composable
fun WorkoutLifts(
    summary: StrengthSummary,
    units: UnitSystem,
    modifier: Modifier = Modifier,
    limit: Int = 6,
    edgePadding: Dp = 14.dp,
    cellPadding: Dp = 14.dp,
    glyphHeight: Dp = 44.dp,
) {
    val recordLifts = summary.records.mapTo(mutableSetOf()) { it.exerciseId }
    // A workout logged in one unit reads in it, whatever the viewer's own units.
    val unit = summary.weightUnit ?: units.weightUnit
    val shown = summary.exercises.take(limit)
    val liftsLabel = tr("strength_workout_lifts")
    Column(modifier.fillMaxWidth().semantics { contentDescription = liftsLabel }) {
        shown.chunked(3).forEach { row ->
            LiftRow(row.size, edgePadding, cellPadding) { cell ->
                val lift = row[cell.index]
                val heaviest = lift.sets.maxOfOrNull { it.weightKg ?: 0.0 } ?: 0.0
                when (cell.slot) {
                    LiftSlot.Name -> {
                        Text(
                            lift.exerciseName,
                            style = MaterialTheme.typography.bodyMedium,
                            color = Kondis.colors.textMuted,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }

                    LiftSlot.Value -> {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            WeightFigure(
                                if (heaviest > 0) {
                                    weightIn(heaviest, unit)
                                } else {
                                    "${lift.sets.maxOfOrNull { it.reps } ?: 0} ${tr("strength_reps_unit")}"
                                },
                                20,
                            )
                            LiftBadge(
                                record = lift.exerciseId in recordLifts,
                                yearRank = lift.yearRank,
                                year = summary.year,
                                modifier = Modifier.padding(start = 6.dp),
                            )
                        }
                    }

                    LiftSlot.Sets -> {
                        val run = heaviestRun(lift.sets, heaviest)
                        val caption = repsCaption(run.reps)
                        val label =
                            if (run.weightKg > 0) {
                                "${weightIn(run.weightKg, unit)}: $caption"
                            } else {
                                "$caption ${tr("strength_reps_unit")}"
                            }
                        Column(
                            Modifier
                                .padding(top = 4.dp, bottom = 16.dp)
                                .clearAndSetSemantics { contentDescription = label },
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            SetGlyph(
                                run.weightKg,
                                lift.equipment,
                                lift.barKg,
                                heaviest,
                                glyphHeight,
                                unit = summary.weightUnit ?: "kg",
                            )
                            Text(
                                caption,
                                style = MaterialTheme.typography.labelMedium,
                                color = Kondis.colors.textMuted,
                            )
                        }
                    }
                }
            }
        }
        val more = summary.exercises.size - shown.size
        if (more > 0) {
            Text(
                tr("strength_achievement_more", more),
                modifier = Modifier.padding(start = edgePadding, bottom = 12.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = Kondis.colors.textMuted,
            )
        }
    }
}

private enum class LiftSlot { Name, Value, Sets }

/**
 * Up to three lifts side by side in thirds of the width, like the stat strip, with a hairline between them.
 * Names, figures and drawings each line up across the row, as the web's subgrid does.
 */
@Composable
private fun LiftRow(
    count: Int,
    edgePadding: Dp,
    cellPadding: Dp,
    cell: @Composable (SlotIndex) -> Unit,
) {
    val line = Kondis.colors.border
    Layout(
        contents =
            LiftSlot.entries.map { slot ->
                { repeat(count) { index -> Box { cell(SlotIndex(slot, index)) } } }
            },
        modifier =
            Modifier.fillMaxWidth().drawBehind {
                for (column in 1 until count) {
                    val x = size.width * column / 3
                    drawLine(line, Offset(x, 0f), Offset(x, size.height), strokeWidth = 1.dp.toPx())
                }
            },
    ) { slots, constraints ->
        val width = constraints.maxWidth
        val third = width / 3
        val edge = edgePadding.roundToPx()
        val inset = cellPadding.roundToPx()
        val gap = 4.dp.roundToPx()

        fun start(column: Int) = column * third + if (column == 0) edge else inset

        fun innerWidth(column: Int) =
            (
                third - (
                    if (column ==
                        0
                    ) {
                        edge
                    } else {
                        inset
                    }
                ) - (if (column == 2) edge else inset)
            ).coerceAtLeast(0)
        val placeables =
            slots.map { measurables ->
                measurables.mapIndexed { column, measurable ->
                    measurable.measure(Constraints(maxWidth = innerWidth(column)))
                }
            }
        val heights = placeables.map { row -> row.maxOfOrNull { it.height } ?: 0 }
        layout(width, heights.sum() + gap * (heights.size - 1)) {
            var y = 0
            placeables.forEachIndexed { slot, row ->
                row.forEachIndexed { column, placeable -> placeable.place(start(column), y) }
                y += heights[slot] + gap
            }
        }
    }
}

private data class SlotIndex(
    val slot: LiftSlot,
    val index: Int,
)

/**
 * Every logged set, a panel per block. Given the finished workout's summary, each weighted set also gets its
 * drawing, lined up at the collar so heavier loads reach further across, and the block's heading carries the
 * heaviest weight with its record or medal for the year. A lift whose every set was a warm-up or a fail has no
 * place in the summary, so the drawing goes by the block's own equipment and bar.
 */
@Composable
fun LoggedSets(
    blocks: List<StrengthViewBlock>,
    summary: StrengthSummary,
    units: UnitSystem,
    modifier: Modifier = Modifier,
) {
    if (blocks.isEmpty()) {
        Text(tr("strength_no_logged_sets"), modifier.padding(horizontal = 20.dp), color = Kondis.colors.textMuted)
        return
    }
    val lifts = summary.exercises.associateBy { it.exerciseId }
    val recordLifts = summary.records.mapTo(mutableSetOf()) { it.exerciseId }
    val unit = summary.weightUnit ?: units.weightUnit
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        blocks.forEach { block ->
            val lift = block.exerciseId?.let(lifts::get)
            // The heaviest set that counted, or for a lift only warmed up or failed, the heaviest set done.
            val heaviest =
                block.sets
                    .filter { it.kind != "warmup" && !it.failed }
                    .maxOfOrNull { it.weightKg ?: 0.0 }
                    ?.takeIf { it > 0 }
                    ?: block.sets.maxOfOrNull { it.weightKg ?: 0.0 }
                    ?: 0.0
            KondisPanel(Modifier.fillMaxWidth()) {
                FlowRow(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        block.exerciseName,
                        Modifier.weight(1f),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (lift != null) {
                        LiftBadge(
                            record = block.exerciseId in recordLifts,
                            yearRank = lift.yearRank,
                            year = summary.year,
                            labelled = true,
                        )
                        if (heaviest > 0) WeightFigure(weightIn(heaviest, unit), 18)
                    }
                }
                val equipment = block.equipment ?: lift?.equipment
                val look =
                    equipment?.let {
                        SetLook(it, if (block.equipment != null) block.barKg else lift?.barKg, heaviest)
                    }
                var working = 0
                block.sets.forEach { set ->
                    if (set.kind == "working") working += 1
                    SetRow(set, working, look)
                }
            }
        }
    }
}

/** How a block's sets are drawn: its equipment, its bar and the weight its tallest column stands for. */
private data class SetLook(
    val equipment: String,
    val barKg: Double?,
    val heaviestKg: Double,
)

@Composable
private fun SetRow(
    set: StrengthViewSet,
    working: Int,
    look: SetLook?,
) {
    val line = Kondis.colors.border
    Row(
        Modifier
            .fillMaxWidth()
            .drawBehind { drawLine(line, Offset.Zero, Offset(size.width, 0f), strokeWidth = 1.dp.toPx()) }
            .heightIn(min = 56.dp)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val record = set.records.isNotEmpty()
        val mark =
            when {
                record -> tr("strength_pr_badge")
                set.kind == "warmup" -> tr("strength_warmup_abbr")
                set.kind == "drop" -> tr("strength_drop_abbr")
                else -> working.toString()
            }
        val markLabel =
            when {
                record -> tr("strength_record")
                set.kind == "warmup" -> tr("strength_kind_warmup")
                set.kind == "drop" -> tr("strength_kind_drop")
                else -> null
            }
        val markColor = if (record) Kondis.colors.medalGold else Kondis.colors.textMuted
        Box(
            Modifier
                .size(32.dp)
                .border(1.dp, if (record) markColor else Kondis.colors.border, CircleShape)
                .then(if (markLabel != null) Modifier.semantics { contentDescription = markLabel } else Modifier),
            contentAlignment = Alignment.Center,
        ) {
            if (set.kind == "warmup" && !record) {
                Icon(WarmupIcon, contentDescription = null, Modifier.size(18.dp), tint = markColor)
            } else {
                Text(
                    mark,
                    style = MaterialTheme.typography.labelMedium,
                    color = markColor,
                    fontWeight = FontWeight.Medium,
                )
            }
        }
        if (look != null) {
            Box(Modifier.widthIn(min = 72.dp).alpha(if (set.kind == "warmup" || set.failed) 0.55f else 1f)) {
                SetGlyph(set.weightKg, look.equipment, look.barKg, look.heaviestKg, 40.dp, unit = set.enteredUnit)
            }
        }
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // Each set as it was typed, so 135 lb stays 135 lb.
            set.weightKg?.let { Text(weightIn(it, set.enteredUnit), fontWeight = FontWeight.Medium) }
            set.reps?.let {
                Text(
                    if (set.weightKg != null) "× $it" else "$it ${tr("strength_reps_unit")}",
                    fontWeight = FontWeight.Medium,
                )
            }
            set.distanceM?.let { Text(tr("strength_value_metres", weightText(it)), fontWeight = FontWeight.Medium) }
            set.durationSeconds?.let { Text(clock(it.toLong()), fontWeight = FontWeight.Medium) }
            effortLabel(set.rpe, set.rir)?.let { Text(it, color = Kondis.colors.textMuted) }
        }
        if (set.failed) {
            Text(
                tr("strength_fail"),
                style = MaterialTheme.typography.bodySmall,
                color = Kondis.colors.danger,
                fontWeight = FontWeight.SemiBold,
            )
        } else if (set.maxReps) {
            Text(
                tr("strength_max_badge"),
                style = MaterialTheme.typography.bodySmall,
                color = Kondis.colors.accentText,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

/** The figure a lift's heaviest set uses on the card and the banner: its weight, most reps breaking a tie. */
internal fun heaviestSet(sets: List<StrengthSummarySet>): StrengthSummarySet? =
    sets
        .filter { (it.weightKg ?: 0.0) > 0 }
        .maxWithOrNull(compareBy<StrengthSummarySet> { it.weightKg }.thenBy { it.reps })

/** The banner a strength workout earns on the card: its medal, what it says, and how many other lifts ranked. */
data class StrengthBanner(
    val rank: Int,
    val record: Boolean,
    val text: String,
    val more: Int,
)

private val recordPriority = mapOf("heaviest" to 0, "e1rm" to 1, "reps_at_weight" to 2)

/**
 * The workout's most notable record, a heavier lift beating a better estimate beating more reps. Without an
 * all-time record, the lift that ranks best this year, as a 5K that is only the year's best still gets a medal.
 */
@Composable
fun strengthBanner(
    summary: StrengthSummary,
    units: UnitSystem,
): StrengthBanner? {
    val record =
        summary.records.minWithOrNull(
            compareBy<StrengthSummaryRecord> { recordPriority[it.kind] ?: 3 }.thenByDescending { it.weightKg },
        )
    val yearBest =
        if (record != null || summary.year == null) {
            null
        } else {
            summary.exercises
                .mapNotNull { lift ->
                    lift.yearRank?.let { rank -> heaviestSet(lift.sets)?.let { Triple(lift, rank, it) } }
                }.minWithOrNull(
                    compareBy<Triple<StrengthSummaryLift, Int, StrengthSummarySet>> {
                        it.second
                    }.thenByDescending { it.third.weightKg },
                )
        }
    val featured = record?.exerciseId ?: yearBest?.first?.exerciseId ?: return null
    val unit = summary.weightUnit ?: units.weightUnit
    val more =
        (summary.records.map { it.exerciseId } + summary.exercises.filter { it.yearRank != null }.map { it.exerciseId })
            .toSet()
            .minus(featured)
            .size
    if (record != null) {
        val weight = weightIn(record.weightKg, unit)
        val text =
            when (record.kind) {
                "reps_at_weight" -> {
                    tr("strength_achievement_reps", record.exerciseName, weight, record.reps)
                }

                "heaviest" -> {
                    tr(
                        "strength_achievement_heaviest",
                        record.exerciseName,
                        tr("strength_weight_times_reps", weight, record.reps),
                    )
                }

                else -> {
                    tr(
                        "strength_achievement_e1rm",
                        record.exerciseName,
                        tr("strength_weight_times_reps", weight, record.reps),
                    )
                }
            }
        return StrengthBanner(1, record = true, text = text, more = more)
    }
    val (lift, rank, top) = yearBest!!
    val set = tr("strength_weight_times_reps", weightIn(top.weightKg!!, unit), top.reps)
    val text =
        if (rank == 1) {
            tr("strength_achievement_year", lift.exerciseName, summary.year!!, set)
        } else {
            tr("strength_achievement_year_ranked", strengthOrdinal(rank), lift.exerciseName, summary.year!!, set)
        }
    return StrengthBanner(rank, record = false, text = text, more = more)
}
