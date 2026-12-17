package app.kondis.takeout

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.formatDuration
import app.kondis.ui.components.Hairline
import app.kondis.ui.components.KondisButton
import app.kondis.ui.components.KondisOutlinedButton
import app.kondis.ui.components.KondisPanel
import app.kondis.ui.components.KondisTopBar
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import kotlinx.coroutines.delay
import java.time.Instant
import kotlin.math.roundToInt

/** Types a takeout may carry; some providers label a .zip with an older type. */
private val ZIP_TYPES = arrayOf("application/zip", "application/x-zip-compressed", "application/x-zip")

@Composable
fun TakeoutRoute(
    source: TakeoutSource,
    onBack: () -> Unit,
    // View models here outlive the screen, so each source keys its own.
    viewModel: TakeoutViewModel =
        hiltViewModel<TakeoutViewModel, TakeoutViewModel.Factory>(key = "takeout-${source.wire}") { factory ->
            factory.create(source)
        },
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val picker =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null) viewModel.pick(uri)
        }
    LifecycleStartEffect(viewModel) {
        viewModel.setVisible(true)
        onStopOrDispose { viewModel.setVisible(false) }
    }
    // The upload only runs while the app does, so the screen stays on until it is sent.
    val view = LocalView.current
    DisposableEffect(view, state.uploading) {
        view.keepScreenOn = state.uploading
        onDispose { view.keepScreenOn = false }
    }
    TakeoutScreen(
        source = source,
        state = state,
        onBack = onBack,
        onChooseFile = {
            viewModel.dismissNotice()
            picker.launch(ZIP_TYPES)
        },
        onResume = viewModel::resume,
        onStop = viewModel::cancel,
        onImportAnother = viewModel::importAnother,
    )
}

@Composable
fun TakeoutScreen(
    source: TakeoutSource,
    state: TakeoutState,
    onBack: () -> Unit,
    onChooseFile: () -> Unit,
    onResume: () -> Unit,
    onStop: () -> Unit,
    onImportAnother: () -> Unit,
    now: Instant? = null,
) {
    val clock by produceState(now ?: Instant.now(), now) {
        if (now != null) return@produceState
        while (true) {
            value = Instant.now()
            delay(1_000)
        }
    }
    Column(Modifier.fillMaxSize()) {
        KondisTopBar(title = tr(source.titleKey), onBack = onBack)
        Column(
            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            val import = state.import
            when {
                state.loading -> {
                    Box(Modifier.fillMaxWidth().padding(top = 40.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    }
                }

                import == null -> {
                    TakeoutIntro(source, state, onChooseFile)
                }

                else -> {
                    ImportCard(
                        state = state,
                        import = import,
                        now = clock,
                        onChooseFile = onChooseFile,
                        onResume = onResume,
                        onStop = onStop,
                        onImportAnother = onImportAnother,
                    )
                }
            }
        }
    }
}

@Composable
private fun TakeoutIntro(
    source: TakeoutSource,
    state: TakeoutState,
    onChooseFile: () -> Unit,
) {
    Text(
        tr(source.descriptionKey),
        style = MaterialTheme.typography.bodyLarge,
    )
    Text(
        tr(source.howToKey),
        style = MaterialTheme.typography.bodyMedium,
        color = Kondis.colors.textMuted,
    )
    KondisButton(onClick = onChooseFile, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
        if (state.busy) {
            CircularProgressIndicator(modifier = Modifier.padding(end = 10.dp).size(18.dp), strokeWidth = 2.dp)
        }
        Text(tr("takeout_choose_file"))
    }
    state.sizeLimit?.let { limit ->
        Text(
            tr("takeout_size_limit", formatBytes(limit)),
            style = MaterialTheme.typography.bodySmall,
            color = Kondis.colors.textMuted,
        )
    }
    state.notice?.let { NoticeText(it) }
}

@Composable
private fun ImportCard(
    state: TakeoutState,
    import: TakeoutImport,
    now: Instant,
    onChooseFile: () -> Unit,
    onResume: () -> Unit,
    onStop: () -> Unit,
    onImportAnother: () -> Unit,
) {
    val status = import.state
    val archive = import.archive
    var confirmStop by remember { mutableStateOf(false) }
    val stopLabel = if (status == TakeoutStatus.Receiving) tr("takeout_stop_upload") else tr("takeout_stop_import")

    KondisPanel(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
            Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(cardTitle(import), style = MaterialTheme.typography.titleLarge)
                    cardSubtitle(state, import)?.let { subtitle ->
                        Text(
                            subtitle,
                            style = MaterialTheme.typography.bodyMedium,
                            color =
                                if (status ==
                                    TakeoutStatus.Failed
                                ) {
                                    Kondis.colors.danger
                                } else {
                                    Kondis.colors.textMuted
                                },
                        )
                    }
                }
                if (!status.finished || status == TakeoutStatus.Completed) BigPercent(state.percent)
            }

            if (!status.finished || status == TakeoutStatus.Completed) {
                SegmentedBar(stepViews(import, state.sentBytes))
            }

            StatsRow(stats(state, import, now))

            if (!status.finished) {
                Hairline()
                StepList(stepViews(import, state.sentBytes))
            }

            state.resume?.let { resume ->
                Hairline()
                val received = archive?.let { (100.0 * it.received / it.size.coerceAtLeast(1)).toInt() } ?: 0
                Text(tr("takeout_resume_hint", resume.name, received), style = MaterialTheme.typography.bodyMedium)
                if (resume.fileAvailable) {
                    KondisButton(onClick = onResume, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
                        Text(tr("takeout_resume_upload"))
                    }
                } else {
                    KondisButton(onClick = onChooseFile, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
                        Text(tr("takeout_choose_file"))
                    }
                }
            }

            if (status.finished) {
                if (import.failures.isNotEmpty()) FailureList(import.failures)
                KondisButton(onClick = onImportAnother, modifier = Modifier.fillMaxWidth()) {
                    Text(tr("takeout_import_another"))
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    KondisOutlinedButton(onClick = { confirmStop = true }, enabled = !state.busy) {
                        Text(stopLabel)
                    }
                    if (status != TakeoutStatus.Receiving) {
                        Text(
                            tr("takeout_leave_app"),
                            style = MaterialTheme.typography.bodyMedium,
                            color = Kondis.colors.textMuted,
                        )
                    }
                }
            }
            state.notice?.let { NoticeText(it) }
        }
    }

    if (confirmStop) {
        AlertDialog(
            onDismissRequest = { confirmStop = false },
            title = { Text(stopLabel) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmStop = false
                        onStop()
                    },
                ) { Text(stopLabel, color = Kondis.colors.danger) }
            },
            dismissButton = {
                TextButton(onClick = { confirmStop = false }) { Text(tr("common_cancel")) }
            },
        )
    }
}

@Composable
private fun cardTitle(import: TakeoutImport): String =
    when (import.state) {
        TakeoutStatus.Receiving -> tr("takeout_uploading_title", import.archive?.name.orEmpty())
        TakeoutStatus.Completed -> tr("takeout_done_title")
        TakeoutStatus.Failed -> tr("takeout_failed_title")
        TakeoutStatus.Cancelled -> tr("takeout_cancelled_title")
        else -> tr("takeout_processing_title")
    }

@Composable
private fun cardSubtitle(
    state: TakeoutState,
    import: TakeoutImport,
): String? =
    when (import.state) {
        TakeoutStatus.Receiving -> {
            when {
                state.retrying -> tr("takeout_retrying")
                state.uploading -> tr("takeout_keep_app_open")
                else -> null
            }
        }

        TakeoutStatus.Scanning, TakeoutStatus.Uploading, TakeoutStatus.Processing -> {
            val active = stepViews(import).firstOrNull { it.state == StepState.Active }
            active?.let { tr(it.step.labelKey) }
        }

        TakeoutStatus.Failed -> {
            import.error ?: tr("strava_import_failed")
        }

        TakeoutStatus.Completed, TakeoutStatus.Cancelled -> {
            import.archive?.name
        }
    }

private data class TakeoutStat(
    val label: String,
    val value: String,
    val suffix: String? = null,
)

@Composable
private fun stats(
    state: TakeoutState,
    import: TakeoutImport,
    now: Instant,
): List<TakeoutStat> {
    val elapsed = TakeoutStat(tr("takeout_elapsed"), formatDuration(elapsedSeconds(import, now)?.toDouble()))
    val total = import.total
    return when (import.state) {
        TakeoutStatus.Receiving -> {
            val archive = import.archive
            val sent = maxOf(state.sentBytes ?: 0, archive?.received ?: 0)
            val size = archive?.size ?: 0
            val left = if (state.uploading) secondsLeft(size - sent, state.bytesPerSecond) else null
            val sentStat = TakeoutStat(tr("takeout_sent"), formatBytes(sent), tr("takeout_of_total", formatBytes(size)))
            // A paused upload has no speed to show; the figures come back when it resumes.
            if (!state.uploading) {
                listOf(elapsed, sentStat)
            } else {
                listOf(
                    elapsed,
                    sentStat,
                    TakeoutStat(tr("takeout_speed"), formatByteRate(state.bytesPerSecond)),
                    TakeoutStat(tr("takeout_time_left"), formatDuration(left?.toDouble())),
                )
            }
        }

        TakeoutStatus.Scanning, TakeoutStatus.Uploading, TakeoutStatus.Processing -> {
            listOf(
                elapsed,
                TakeoutStat(
                    tr("takeout_step"),
                    stepNumber(import).toString(),
                    tr("takeout_of_total", TakeoutStep.entries.size.toString()),
                ),
                TakeoutStat(
                    tr("takeout_activities"),
                    if (total == null) "—" else import.processed.toString(),
                    total?.let { tr("takeout_of_total", it.toString()) },
                ),
            )
        }

        TakeoutStatus.Completed -> {
            outcome(import)
        }

        TakeoutStatus.Failed, TakeoutStatus.Cancelled -> {
            if (import.processed > 0) outcome(import) else listOf(elapsed)
        }
    }
}

@Composable
private fun outcome(import: TakeoutImport): List<TakeoutStat> =
    listOf(
        TakeoutStat(tr("takeout_imported"), import.imported.toString()),
        TakeoutStat(tr("takeout_duplicates"), import.duplicates.toString()),
        TakeoutStat(tr("takeout_failed"), import.failed.toString()),
    )

@Composable
private fun BigPercent(percent: Int) {
    Text(
        buildAnnotatedString {
            append(percent.toString())
            withStyle(SpanStyle(fontSize = 20.sp, color = Kondis.colors.textMuted)) { append("%") }
        },
        style = MaterialTheme.typography.displayMedium.copy(fontWeight = FontWeight.SemiBold),
        color = Kondis.colors.text,
        maxLines = 1,
    )
}

/** One segment per step, as wide as that step's share of the overall percent. */
@Composable
private fun SegmentedBar(steps: List<StepView>) {
    val pulse by rememberInfiniteTransition(label = "takeout-pulse").animateFloat(
        initialValue = 0.35f,
        targetValue = 0.9f,
        animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse),
        label = "takeout-pulse-alpha",
    )
    Row(Modifier.fillMaxWidth().height(8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        steps.forEach { view ->
            Box(
                Modifier
                    .weight(view.step.weight.toFloat())
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(4.dp))
                    .background(Kondis.colors.surfaceMuted)
                    .border(1.dp, Kondis.colors.border, RoundedCornerShape(4.dp)),
            ) {
                val fraction = view.fraction
                when {
                    view.state == StepState.Active && fraction == null -> {
                        Box(Modifier.fillMaxSize().alpha(pulse).background(Kondis.colors.accent))
                    }

                    fraction != null && fraction > 0f -> {
                        Box(Modifier.fillMaxHeight().fillMaxWidth(fraction).background(Kondis.colors.accent))
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StatsRow(stats: List<TakeoutStat>) {
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(28.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        stats.forEach { stat ->
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(stat.label, style = MaterialTheme.typography.labelMedium, color = Kondis.colors.textMuted)
                Text(
                    buildAnnotatedString {
                        append(stat.value)
                        stat.suffix?.let { suffix ->
                            withStyle(
                                SpanStyle(
                                    color = Kondis.colors.textMuted,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium,
                                ),
                            ) { append(" $suffix") }
                        }
                    },
                    style = MaterialTheme.typography.headlineSmall,
                    color = Kondis.colors.text,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}

@Composable
private fun StepList(steps: List<StepView>) {
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        steps.forEach { view ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                StepMarker(view.state)
                Text(
                    tr(view.step.labelKey),
                    modifier = Modifier.weight(1f),
                    style =
                        if (view.state == StepState.Active) {
                            MaterialTheme.typography.titleSmall
                        } else {
                            MaterialTheme.typography.bodyMedium
                        },
                    color = if (view.state == StepState.Pending) Kondis.colors.textMuted else Kondis.colors.text,
                )
                val fraction = view.fraction
                if (view.state == StepState.Active && fraction != null) {
                    Text(
                        "${(fraction * 100).roundToInt()}%",
                        style = MaterialTheme.typography.titleSmall,
                        color = Kondis.colors.text,
                    )
                }
            }
        }
    }
}

/** A check when done, a ring with a dot while running, an empty circle until then. */
@Composable
private fun StepMarker(state: StepState) {
    val size = 20.dp
    when (state) {
        StepState.Done -> {
            Box(
                Modifier.size(size).clip(CircleShape).background(Kondis.colors.accent),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Rounded.Check,
                    contentDescription = null,
                    tint = Kondis.colors.onAccent,
                    modifier = Modifier.size(14.dp),
                )
            }
        }

        StepState.Active -> {
            Box(
                Modifier.size(size).border(2.dp, Kondis.colors.accent, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Box(Modifier.size(6.dp).clip(CircleShape).background(Kondis.colors.accent))
            }
        }

        StepState.Pending -> {
            Box(Modifier.size(size).border(1.5.dp, Kondis.colors.borderStrong, CircleShape))
        }
    }
}

@Composable
private fun FailureList(failures: List<TakeoutFailure>) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(tr("strava_failed_items"), style = MaterialTheme.typography.titleSmall)
        failures.forEach { failure ->
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    failure.name?.takeIf(String::isNotBlank) ?: failure.itemKey.substringAfterLast('/'),
                    style = MaterialTheme.typography.bodyMedium,
                )
                failure.error?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = Kondis.colors.textMuted)
                }
            }
        }
    }
}

@Composable
private fun NoticeText(notice: TakeoutNotice) {
    Column {
        Text(
            if (notice.argument != null) tr(notice.key, notice.argument) else tr(notice.key),
            color = Kondis.colors.danger,
            style = MaterialTheme.typography.bodyMedium,
        )
        notice.reason?.let { reason ->
            Text(
                tr("error_reason", reason),
                style = MaterialTheme.typography.bodySmall,
                color = Kondis.colors.textMuted,
            )
        }
    }
}
