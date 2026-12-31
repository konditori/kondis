package app.kondis.strength

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import app.kondis.data.logFailure
import app.kondis.data.remote.ActivityEventClient
import app.kondis.ui.components.KondisTextButton
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import retrofit2.HttpException
import java.time.Duration
import java.time.Instant
import javax.inject.Inject

@Composable
fun LiveStrengthCard(
    activity: StrengthLiveActivity,
    progress: StrengthLiveProgress,
    onClick: () -> Unit,
) {
    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(activity.id) {
        while (true) {
            now = Instant.now()
            delay(1000)
        }
    }
    val elapsed =
        Duration.between(Instant.parse(activity.startedAt), progress.pausedAt?.let(Instant::parse) ?: now).seconds -
            progress.pausedSeconds
    Column(
        Modifier
            .fillMaxWidth()
            .background(Kondis.colors.surface, MaterialTheme.shapes.medium)
            .border(
                1.dp,
                Kondis.colors.border,
                MaterialTheme.shapes.medium,
            ).clickable(onClick = onClick)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Column(Modifier.weight(1f)) {
                Text(
                    progress.workoutName,
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                val status = tr(if (activity.status == "paused") "paused" else "strength_lifting_now")
                Text(listOfNotNull(activity.athlete?.name, status).joinToString(" · "), color = Kondis.colors.textMuted)
            }
            Text(clock(elapsed), fontWeight = FontWeight.SemiBold)
        }
        progress.lastSet?.let { set ->
            val load = set.weightKg?.let { weightIn(it, set.enteredUnit) }
            val reps = set.reps?.let { if (load == null) "$it ${tr("strength_reps_unit")}" else "× $it" }
            Text(listOfNotNull(set.exerciseName, load, reps).joinToString(" "), fontWeight = FontWeight.Medium)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(9.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            progress.exercises.forEach { exercise ->
                FlowRow(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    exercise.marks.forEach { mark ->
                        val color =
                            when (mark) {
                                "record" -> Kondis.colors.medalGold
                                "done" -> Kondis.colors.textMuted
                                else -> Kondis.colors.borderStrong
                            }
                        Box(
                            Modifier.size(9.dp).border(1.dp, color, CircleShape).background(
                                if (mark ==
                                    "open"
                                ) {
                                    ColorTransparent
                                } else {
                                    color
                                },
                                CircleShape,
                            ),
                        )
                    }
                }
            }
        }
        Text(
            tr("strength_set_progress", progress.setsDone, progress.setsPlanned),
            color = Kondis.colors.textMuted,
            style = MaterialTheme.typography.bodySmall,
        )
    }
}

private val ColorTransparent = androidx.compose.ui.graphics.Color.Transparent

@HiltViewModel
class LiveStrengthViewModel
    @Inject
    constructor(
        private val repository: StrengthRepository,
        private val events: ActivityEventClient,
    ) : ViewModel() {
        var workout by mutableStateOf<StrengthLiveView?>(null)
            private set
        var unavailable by mutableStateOf(false)
            private set

        /** The workout on screen. The screen of the last one may still be closing, and hear of news. */
        private var watched: String? = null

        /** Whose [workout] it is to see. */
        private var account: String? = null

        suspend fun watch(id: String) {
            // Screens share this view model, so another workout must not show while this one loads.
            if (id != watched) {
                watched = id
                workout = null
                unavailable = false
            }
            val current = repository.account()
            if (current != account) {
                // After signing in with another account, what is here was for someone else.
                account = current
                workout = null
                unavailable = false
            }
            refresh(id)
            events.observeStrength().collect { event ->
                if (event.type == "connected" ||
                    (event.type == "live-strength.updated" && event.activityId == id)
                ) {
                    refresh(id)
                }
            }
        }

        private suspend fun refresh(id: String) {
            try {
                val answer = repository.liveWorkout(id)
                if (id != watched) return
                workout = answer
                unavailable = false
            } catch (error: CancellationException) {
                throw error
            } catch (error: HttpException) {
                if (id == watched) unavailable = error.code() == 404
                if (error.code() != 404) logFailure(TAG, "Could not refresh the live workout", error)
            } catch (error: java.io.IOException) {
                // Return to the visible workout when the connection resumes.
                logFailure(TAG, "Could not refresh the live workout", error)
            }
        }
    }

@Composable
fun LiveStrengthRoute(
    id: String,
    onBack: () -> Unit,
    onActivity: (String) -> Unit,
    viewModel: LiveStrengthViewModel = hiltViewModel(),
) {
    LaunchedEffect(id) { viewModel.watch(id) }
    val workout = viewModel.workout
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { KondisTextButton(onClick = onBack) { Text(tr("back")) } }
        if (viewModel.unavailable) {
            item { Text(tr("strength_workout_unavailable")) }
        } else if (workout != null) {
            item {
                Text(workout.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                Text(workout.athlete.name, color = Kondis.colors.textMuted)
                workout.activityId?.let { activityId ->
                    KondisTextButton(onClick = { onActivity(activityId) }) { Text(tr("strength_view_activity")) }
                }
            }
            items(workout.blocks) { block ->
                Column(
                    Modifier
                        .fillMaxWidth()
                        .background(
                            Kondis.colors.surface,
                            MaterialTheme.shapes.medium,
                        ).padding(12.dp),
                ) {
                    Text(block.exerciseName, style = MaterialTheme.typography.titleLarge)
                    block.sets.forEach { set ->
                        Row(
                            Modifier.fillMaxWidth().padding(vertical = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (set.kind !=
                                "working"
                            ) {
                                Text(tr("strength_kind_${set.kind}"), color = Kondis.colors.textMuted)
                            }
                            set.weightKg?.let { Text(weightIn(it, set.enteredUnit)) }
                            set.reps?.let {
                                Text(
                                    if (set.weightKg !=
                                        null
                                    ) {
                                        "× $it"
                                    } else {
                                        "$it ${tr("strength_reps_unit")}"
                                    },
                                )
                            }
                            set.durationSeconds?.let { Text(clock(it.toLong())) }
                            set.distanceM?.let { Text(tr("strength_value_metres", weightText(it))) }
                            effortLabel(set.rpe, set.rir)?.let { Text(it, color = Kondis.colors.textMuted) }
                            if (set.records.isNotEmpty()) Text(tr("strength_pr_badge"), color = Kondis.colors.medalGold)
                        }
                    }
                }
            }
            if (workout.blocks.isEmpty()) item { Text(tr("strength_no_logged_sets"), color = Kondis.colors.textMuted) }
        } else {
            item {
                Box(Modifier.fillMaxWidth().padding(top = 40.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            }
        }
    }
}

private const val TAG = "KondisStrength"
