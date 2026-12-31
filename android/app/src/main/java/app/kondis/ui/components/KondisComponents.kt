package app.kondis.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.layout
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis

/** A 1dp line in the border color. Use it to separate sticky bars and stat cells. */
@Composable
fun Hairline(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(1.dp).background(Kondis.colors.border))
}

@Composable
fun VerticalHairline(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxHeight().width(1.dp).background(Kondis.colors.border))
}

/**
 * The web's panel: a flat surface with a 1dp border and a 10dp radius. It never
 * carries a shadow, and panels are not nested inside each other.
 */
@Composable
fun KondisPanel(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = MaterialTheme.shapes.medium
    Column(
        modifier =
            modifier
                .clip(shape)
                .background(Kondis.colors.surface)
                .border(1.dp, Kondis.colors.border, shape)
                .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier),
        content = content,
    )
}

/**
 * One row of a [KondisPanel] as a lazy list item of its own: rows from [first] to [last] stacked without a gap look
 * exactly like one panel holding them all.
 */
@Composable
fun KondisPanelRow(
    first: Boolean,
    last: Boolean,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    // A panel that runs on past the row where it has a neighbour, and is cut off there.
    val above = if (first) 0.dp else PANEL_OVERHANG
    val below = if (last) 0.dp else PANEL_OVERHANG
    KondisPanel(
        modifier.clipToBounds().layout { measurable, constraints ->
            val panel = measurable.measure(constraints)
            layout(panel.width, panel.height - above.roundToPx() - below.roundToPx()) {
                panel.place(0, -above.roundToPx())
            }
        },
    ) {
        Column(Modifier.padding(top = above, bottom = below), content = content)
    }
}

/** More than the panel's corner radius, so the part of it in between two rows has straight sides. */
private val PANEL_OVERHANG = 16.dp

/** Filled orange button with dark text, as on the web. Use one per screen. */
@Composable
fun KondisButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    contentPadding: PaddingValues = ButtonDefaults.ContentPadding,
    content: @Composable RowScope.() -> Unit,
) {
    Button(
        onClick = onClick,
        modifier = modifier.heightIn(min = 48.dp),
        enabled = enabled,
        shape = MaterialTheme.shapes.small,
        colors =
            ButtonDefaults.buttonColors(
                containerColor = Kondis.colors.accent,
                contentColor = Kondis.colors.onAccent,
                disabledContainerColor = Kondis.colors.surfaceMuted,
                disabledContentColor = Kondis.colors.textMuted,
            ),
        elevation = null,
        contentPadding = contentPadding,
        content = content,
    )
}

/** Secondary action: surface fill, 1dp border, body-colored text. */
@Composable
fun KondisOutlinedButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    contentPadding: PaddingValues = ButtonDefaults.ContentPadding,
    content: @Composable RowScope.() -> Unit,
) {
    OutlinedButton(
        onClick = onClick,
        modifier = modifier.heightIn(min = 48.dp),
        enabled = enabled,
        shape = MaterialTheme.shapes.small,
        colors =
            ButtonDefaults.outlinedButtonColors(
                containerColor = Kondis.colors.surface,
                contentColor = Kondis.colors.text,
                disabledContentColor = Kondis.colors.textMuted,
            ),
        border = BorderStroke(1.dp, if (enabled) Kondis.colors.borderStrong else Kondis.colors.border),
        contentPadding = contentPadding,
        content = content,
    )
}

/**
 * Borderless action in the body text color. Material's TextButton takes `primary`, the readable orange,
 * which suits a lone link but turns a screen of tappable values and list rows orange.
 */
@Composable
fun KondisTextButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    contentPadding: PaddingValues = ButtonDefaults.TextButtonContentPadding,
    content: @Composable RowScope.() -> Unit,
) {
    TextButton(
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        colors =
            ButtonDefaults.textButtonColors(
                contentColor = Kondis.colors.text,
                disabledContentColor = Kondis.colors.textMuted,
            ),
        contentPadding = contentPadding,
        content = content,
    )
}

/**
 * Screen header. Sits on the page color and is separated from scrolling content
 * by a hairline, like the web's sticky header.
 */
@Composable
fun KondisTopBar(
    title: String,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Column(modifier.fillMaxWidth().background(Kondis.colors.page)) {
        Row(
            Modifier
                .fillMaxWidth()
                .height(56.dp)
                .padding(start = if (onBack == null) 20.dp else 4.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (onBack != null) {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = tr("back"))
                }
            }
            Text(
                title,
                modifier = Modifier.weight(1f).padding(start = if (onBack == null) 0.dp else 4.dp),
                style = MaterialTheme.typography.titleMedium.copy(fontSize = 18.sp),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            actions()
        }
        Hairline()
    }
}

data class StatItem(
    val label: String,
    val value: String,
)

/**
 * A row of figures split by hairlines: label on top, number below with its unit
 * in the muted color. Formatted values such as "6.80 km" are split at the last space.
 */
@Composable
fun StatStrip(
    stats: List<StatItem>,
    modifier: Modifier = Modifier,
    valueSize: Dp = 26.dp,
    horizontalPadding: Dp = 16.dp,
    /** Padding at the outer ends of the strip, for strips that align with text above them. */
    edgePadding: Dp = horizontalPadding,
) {
    Row(modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
        stats.forEachIndexed { index, stat ->
            if (index > 0) VerticalHairline()
            StatCell(
                stat = stat,
                valueSize = valueSize,
                modifier =
                    Modifier.weight(1f).padding(
                        start = if (index == 0) edgePadding else horizontalPadding,
                        end = if (index == stats.lastIndex) edgePadding else horizontalPadding,
                        top = 12.dp,
                        bottom = 12.dp,
                    ),
            )
        }
    }
}

/** [number] with its unit after it, smaller and in the muted color. */
@Composable
fun numberWithUnit(
    number: String,
    unit: String?,
): AnnotatedString =
    buildAnnotatedString {
        append(number)
        if (unit != null) {
            withStyle(
                SpanStyle(color = Kondis.colors.textMuted, fontSize = 14.sp, fontWeight = FontWeight.Medium),
            ) { append(" $unit") }
        }
    }

@Composable
fun StatCell(
    stat: StatItem,
    modifier: Modifier = Modifier,
    valueSize: Dp = 26.dp,
) {
    val (number, unit) = splitUnit(stat.value)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            stat.label,
            style = MaterialTheme.typography.labelMedium,
            color = Kondis.colors.textMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            numberWithUnit(number, unit),
            style =
                MaterialTheme.typography.headlineMedium.copy(
                    fontSize = valueSize.value.sp,
                    lineHeight = (valueSize.value * 1.1f).sp,
                ),
            color = Kondis.colors.text,
            maxLines = 1,
            softWrap = false,
        )
    }
}

/** Splits "6.80 km" into "6.80" and "km". Values without a unit come back whole. */
fun splitUnit(value: String): Pair<String, String?> {
    val index = value.lastIndexOf(' ')
    if (index <= 0 || index == value.lastIndex) return value to null
    val unit = value.substring(index + 1)
    return if (unit.any(Char::isDigit)) value to null else value.substring(0, index) to unit
}

/** Small bordered label for activity tags, matching the web's tag chip. */
@Composable
fun TagChip(
    text: String,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.extraSmall,
        color = Kondis.colors.surface,
        border = BorderStroke(1.dp, Kondis.colors.border),
    ) {
        Text(
            text,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            style = MaterialTheme.typography.labelSmall,
            color = Kondis.colors.textMuted,
        )
    }
}

/** Circle with the athlete's initial, used until (or instead of) a profile photo. */
@Composable
fun InitialAvatar(
    name: String?,
    modifier: Modifier = Modifier,
    size: Dp = 44.dp,
) {
    Box(
        modifier.size(size).clip(CircleShape).background(Kondis.colors.accentText),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            name?.trim()?.firstOrNull()?.uppercase() ?: "?",
            color = Kondis.colors.page,
            fontSize = (size.value * 0.42f).sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

/** The brand mark used next to the name, as on kondis.org. */
const val KONDIS_LOGO = "😰"
