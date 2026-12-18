package app.kondis.ui.record

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.FitnessCenter
import androidx.compose.material.icons.outlined.Route
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis

/** The Record tab's first screen: what to record, a route with GPS or a strength workout. */
@Composable
fun RecordChooser(
    onGpsActivity: () -> Unit,
    onStrength: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier =
            modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            tr("record"),
            modifier = Modifier.padding(bottom = 4.dp),
            style = MaterialTheme.typography.headlineMedium,
            fontWeight = FontWeight.SemiBold,
        )
        RecordChoice(
            icon = Icons.Outlined.Route,
            title = tr("record_gps_activity"),
            hint = tr("record_gps_activity_hint"),
            onClick = onGpsActivity,
            modifier = Modifier.testTag("record-gps-activity"),
        )
        RecordChoice(
            icon = Icons.Outlined.FitnessCenter,
            title = tr("record_strength"),
            hint = tr("record_strength_hint"),
            onClick = onStrength,
            modifier = Modifier.testTag("record-strength"),
        )
    }
}

@Composable
private fun RecordChoice(
    icon: ImageVector,
    title: String,
    hint: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    KondisPanel(
        modifier = modifier.fillMaxWidth().semantics { role = Role.Button },
        onClick = onClick,
    ) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 88.dp).padding(horizontal = 16.dp, vertical = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Box(
                Modifier.size(48.dp).clip(MaterialTheme.shapes.small).background(Kondis.colors.accentSoft),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon, contentDescription = null, tint = Kondis.colors.accentText, modifier = Modifier.size(24.dp))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(hint, style = MaterialTheme.typography.bodyMedium, color = Kondis.colors.textMuted)
            }
            Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = Kondis.colors.textMuted)
        }
    }
}
