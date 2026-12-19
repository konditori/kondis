package app.kondis.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.scene.Scene
import androidx.navigation3.scene.SceneStrategy
import androidx.navigation3.scene.SceneStrategyScope
import app.kondis.ui.components.KONDIS_LOGO
import app.kondis.ui.components.VerticalHairline
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis

/** From this window width the tabs move from the bottom bar to a rail along the side. */
internal val NavigationRailMinWidth = 600.dp

/** From this window width the feed stays on screen beside what it opened. */
internal val TwoPaneMinWidth = 840.dp

/** Screens on their own grow no wider than this, so lines and cards keep a readable length. */
internal val ReadableMaxWidth = 720.dp

/** The feed's width beside a detail pane: about a phone's, which its cards are drawn for. */
private val ListPaneWidth = 400.dp

/** Entry metadata: the screen keeps its pane on the left on a wide window, and what it opens shows beside it. */
internal const val LIST_PANE = "kondis.listPane"

/** Entry metadata: the screen fills the window however wide it is, as a full-screen map does. */
internal const val FULL_BLEED = "kondis.fullBleed"

/**
 * Lays out the back stack for a window wider than a phone. A stack that starts at a list pane (the feed)
 * shows it on the left and the top of the stack on the right, with a placeholder until something is
 * opened; any other screen stays centred at a readable width. Narrow windows get the default single pane.
 */
internal class AdaptiveSceneStrategy(
    private val wide: Boolean,
    private val twoPane: Boolean,
) : SceneStrategy<NavKey> {
    override fun SceneStrategyScope<NavKey>.calculateScene(entries: List<NavEntry<NavKey>>): Scene<NavKey>? {
        if (!wide) return null
        val root = entries.firstOrNull() ?: return null
        if (twoPane && root.metadata[LIST_PANE] == true) {
            return ListDetailScene(
                list = root,
                detail = entries.drop(1).lastOrNull(),
                previousEntries = entries.dropLast(1),
            )
        }
        val top = entries.last()
        if (top.metadata[FULL_BLEED] == true) return null
        return ReadableScene(top, entries.dropLast(1))
    }
}

/** A list pane on the left and the screen it opened on the right. */
private data class ListDetailScene(
    val list: NavEntry<NavKey>,
    val detail: NavEntry<NavKey>?,
    override val previousEntries: List<NavEntry<NavKey>>,
) : Scene<NavKey> {
    // One key whatever the detail shows, so opening another activity swaps the pane instead of sliding
    // the whole window, the feed included.
    override val key: Any = ListDetailScene::class to list.contentKey
    override val entries: List<NavEntry<NavKey>> = listOfNotNull(list, detail)
    override val content: @Composable () -> Unit = {
        Row(Modifier.fillMaxSize()) {
            Box(Modifier.width(ListPaneWidth).fillMaxHeight()) { list.Content() }
            VerticalHairline()
            Box(Modifier.weight(1f).fillMaxHeight()) {
                if (detail != null) detail.Content() else NothingSelected()
            }
        }
    }
}

/** One screen, centred at a readable width. */
private data class ReadableScene(
    val entry: NavEntry<NavKey>,
    override val previousEntries: List<NavEntry<NavKey>>,
) : Scene<NavKey> {
    override val key: Any = ReadableScene::class to entry.contentKey
    override val entries: List<NavEntry<NavKey>> = listOf(entry)
    override val content: @Composable () -> Unit = {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            Box(Modifier.widthIn(max = ReadableMaxWidth).fillMaxSize()) { entry.Content() }
        }
    }
}

/** The detail pane before an activity is chosen. */
@Composable
private fun NothingSelected() {
    Column(
        Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(KONDIS_LOGO, style = MaterialTheme.typography.headlineMedium)
        Text(
            tr("no_activity_selected"),
            modifier = Modifier.padding(top = 12.dp),
            style = MaterialTheme.typography.titleLarge,
            color = Kondis.colors.text,
            textAlign = TextAlign.Center,
        )
        Text(
            tr("choose_activity_to_show"),
            modifier = Modifier.padding(top = 8.dp),
            style = MaterialTheme.typography.bodyLarge,
            color = Kondis.colors.textMuted,
            textAlign = TextAlign.Center,
        )
    }
}

/**
 * The tabs down the side of a wide window. The active tab's icon sits on a soft accent pill, the rail's
 * counterpart of the bottom bar's top-edge marker.
 */
@Composable
internal fun KondisNavigationRail(
    current: NavKey?,
    onSelect: (NavKey) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(modifier.fillMaxHeight().background(Kondis.colors.surface)) {
        Column(
            Modifier
                .windowInsetsPadding(
                    WindowInsets.systemBars
                        .union(WindowInsets.displayCutout)
                        .only(WindowInsetsSides.Vertical + WindowInsetsSides.Start),
                ).width(80.dp)
                .fillMaxHeight()
                .padding(top = 12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            destinations.forEach { destination ->
                val selected = tabOf(current) == destination.key
                val tint = if (selected) Kondis.colors.accentText else Kondis.colors.textMuted
                Column(
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .height(64.dp)
                            .selectable(selected = selected, role = Role.Tab) { onSelect(destination.key) },
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(
                        Modifier
                            .size(width = 56.dp, height = 32.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .background(if (selected) Kondis.colors.accentSoft else Color.Transparent),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(destination.icon, contentDescription = null, tint = tint, modifier = Modifier.size(22.dp))
                    }
                    Text(
                        tr(destination.labelKey),
                        modifier = Modifier.padding(top = 4.dp),
                        style = MaterialTheme.typography.labelSmall,
                        color = tint,
                    )
                }
            }
        }
        VerticalHairline()
    }
}
