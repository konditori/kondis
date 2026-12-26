package app.kondis.ui.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ListAlt
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.RadioButtonUnchecked
import androidx.compose.material.icons.rounded.Straighten
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.UnitSystem
import app.kondis.takeout.TakeoutSource
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.KondisOutlinedButton
import app.kondis.ui.i18n.tr

@Composable
fun SettingsRoute(
    isAdmin: Boolean,
    onJobs: () -> Unit,
    onImportTakeout: (TakeoutSource) -> Unit,
    viewModel: SettingsViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    SettingsScreen(
        state = state,
        onServerUrlChange = viewModel::setServerUrlDraft,
        onUnitChange = viewModel::setUnits,
        onSave = viewModel::saveAndTest,
        onSignOut = viewModel::signOut,
        isAdmin = isAdmin,
        onJobs = onJobs,
        onImportTakeout = onImportTakeout,
    )
}

@Composable
fun SettingsScreen(
    state: SettingsUiState,
    onServerUrlChange: (String) -> Unit,
    onUnitChange: (UnitSystem) -> Unit,
    onSave: () -> Unit,
    onSignOut: () -> Unit,
    isAdmin: Boolean,
    onJobs: () -> Unit,
    onImportTakeout: (TakeoutSource) -> Unit,
) {
    var showSignOutConfirmation by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Text(tr("settings"), style = MaterialTheme.typography.displaySmall)
        Card(
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth().padding(top = 18.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    Icon(
                        Icons.Rounded.Straighten,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(tr("units_of_measurement"), style = MaterialTheme.typography.titleLarge)
                        Text(
                            tr("units_account_hint"),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                    UnitOption(
                        label = tr("metric"),
                        selected = state.settings.unitSystem == UnitSystem.Metric,
                        onClick = { onUnitChange(UnitSystem.Metric) },
                        modifier = Modifier.weight(1f),
                    )
                    UnitOption(
                        label = tr("imperial"),
                        selected = state.settings.unitSystem == UnitSystem.Imperial,
                        onClick = { onUnitChange(UnitSystem.Imperial) },
                        modifier = Modifier.weight(1f),
                    )
                }
                KondisButton(onClick = { onUnitChange(state.settings.unitSystem) }) {
                    Text(tr("save_preference"))
                }
            }
        }
        if (state.serverActive) {
            TakeoutSource.entries.forEach { source ->
                SettingsLinkCard(
                    icon = Icons.Rounded.UploadFile,
                    title = tr(source.titleKey),
                    description = tr(source.descriptionKey),
                    onClick = { onImportTakeout(source) },
                )
            }
        }
        if (isAdmin) {
            Card(
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                onClick = onJobs,
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(20.dp),
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Icon(
                        Icons.AutoMirrored.Rounded.ListAlt,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(tr("job_queues"), style = MaterialTheme.typography.titleLarge)
                        Text(
                            tr("job_queues_description"),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
            }
        }
        Text(tr("server_url"), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(top = 10.dp))
        OutlinedTextField(
            value = state.serverUrlDraft,
            onValueChange = onServerUrlChange,
            enabled = !state.serverActive,
            modifier = Modifier.fillMaxWidth(),
            leadingIcon = { Icon(Icons.Rounded.Dns, null) },
            supportingText =
                if (!state.serverActive) {
                    { Text(tr("server_url_settings_example")) }
                } else {
                    null
                },
            singleLine = true,
        )
        if (state.serverActive) {
            KondisOutlinedButton(
                onClick = { showSignOutConfirmation = true },
                modifier = Modifier.fillMaxWidth(),
            ) { Text(tr("auth_sign_out")) }
        } else {
            KondisButton(onClick = onSave, enabled = !state.checking, modifier = Modifier.fillMaxWidth()) {
                if (state.checking) {
                    CircularProgressIndicator(
                        modifier = Modifier.padding(end = 10.dp),
                        strokeWidth = 2.dp,
                    )
                }
                Text(if (state.checking) tr("checking") else tr("save_and_test_connection"))
            }
        }
        state.message?.let { message ->
            Text(
                message,
                color =
                    if (message ==
                        "Connected successfully"
                    ) {
                        MaterialTheme.colorScheme.primary
                    } else {
                        MaterialTheme.colorScheme.error
                    },
            )
        }
    }

    if (showSignOutConfirmation) {
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { showSignOutConfirmation = false },
            title = { Text(tr("sign_out_confirmation_title")) },
            text = { Text(tr("sign_out_confirmation")) },
            confirmButton = {
                androidx.compose.material3.TextButton(
                    onClick = {
                        showSignOutConfirmation = false
                        onSignOut()
                    },
                ) { Text(tr("auth_sign_out")) }
            },
            dismissButton = {
                androidx.compose.material3.TextButton(onClick = { showSignOutConfirmation = false }) {
                    Text(tr("common_cancel"))
                }
            },
        )
    }
}

@Composable
private fun UnitOption(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        onClick = onClick,
        modifier = modifier,
        colors =
            CardDefaults.cardColors(
                containerColor =
                    if (selected) {
                        MaterialTheme.colorScheme.primaryContainer
                    } else {
                        MaterialTheme.colorScheme.surface
                    },
            ),
        border =
            androidx.compose.foundation.BorderStroke(
                1.dp,
                if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
            ),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(18.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(
                if (selected) Icons.Rounded.CheckCircle else Icons.Rounded.RadioButtonUnchecked,
                contentDescription = null,
                tint = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(label, style = MaterialTheme.typography.titleMedium)
        }
    }
}

@Composable
private fun SettingsLinkCard(
    icon: ImageVector,
    title: String,
    description: String,
    onClick: () -> Unit,
) {
    Card(
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(20.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
            Column(modifier = Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleLarge)
                Text(
                    description,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}
