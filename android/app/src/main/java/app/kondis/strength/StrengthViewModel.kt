package app.kondis.strength

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.remote.ActivityEventClient
import app.kondis.data.settings.SettingsRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import javax.inject.Inject

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class StrengthViewModel
    @Inject
    constructor(
        private val repository: StrengthRepository,
        settings: SettingsRepository,
        events: ActivityEventClient,
    ) : ViewModel() {
        val snapshot =
            settings.settings
                .map { it.accountKey }
                .distinctUntilChanged()
                .flatMapLatest { key -> key?.let(repository::observe) ?: flowOf(StrengthSnapshot()) }
                .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), StrengthSnapshot())
        private val _busy = MutableStateFlow(false)
        val busy = _busy.asStateFlow()
        private val _error = MutableStateFlow<String?>(null)
        val error = _error.asStateFlow()

        init {
            viewModelScope.launch { recover { repository.refreshCatalog() } }
            viewModelScope.launch { recover { repository.refreshActive() } }
            viewModelScope.launch {
                events.observeStrength().collect { event ->
                    val local = snapshot.value.document?.workout
                    val newer =
                        local == null ||
                            (local.id == event.activityId && (event.revision ?: 0) > local.revision)
                    if (event.type == "connected" || (event.type == "strength-workout.updated" && newer)) {
                        recover { repository.refreshActive() }
                    }
                }
            }
        }

        fun start(
            routineId: String? = null,
            repeatId: String? = null,
        ) = action("strength_start_failed") {
            repository.start(routineId, repeatId)
        }

        fun addExercise(
            id: String,
            copy: Boolean,
        ) = action("strength_add_exercise_failed") { repository.addExercise(id, copy) }

        fun edit(
            block: StrengthBlock,
            updated: StrengthSet,
        ) = edit(setUpsert(block.id, updated))

        fun removeSet(id: String) = edit(removeStrengthItem("set.delete", id))

        fun removeExercise(id: String) = edit(removeStrengthItem("block.delete", id))

        fun addSet(
            block: StrengthBlock,
            kind: String = "working",
        ) {
            val last = block.sets.lastOrNull { it.kind == kind }
            val position =
                if (kind == "warmup") {
                    val first = block.sets.firstOrNull { it.kind != "warmup" }?.position ?: 1.0
                    ((last?.position ?: (first - 1)) + first) / 2
                } else {
                    (block.sets.lastOrNull()?.position ?: 0.0) + 1
                }
            edit(
                block,
                StrengthSet(strengthId(), position, kind, last?.weightKg, last?.enteredUnit ?: "kg", last?.reps),
            )
        }

        fun addWarmups(block: StrengthBlock) {
            val document = snapshot.value.document ?: return
            val exercise = document.context.exercises.find { it.id == block.exerciseId }
            val prefs = document.context.preferences
            val bar = exercise?.preference?.barKg ?: prefs.barKg
            val target = block.sets.firstOrNull { it.kind == "working" }?.let { it.weightKg ?: it.targetWeightKg }
            val smallest = prefs.plates.filter { it.count >= 2 }.minOfOrNull { it.weightKg }
            val warmups = if (target != null && smallest != null) warmups(target, bar, smallest) else emptyList()
            if (warmups.isEmpty()) return addSet(block, "warmup")
            val first = block.sets.firstOrNull()?.position ?: 1.0
            edit(
                *warmups
                    .mapIndexed { index, (weight, reps) ->
                        setUpsert(
                            block.id,
                            StrengthSet(strengthId(), first - warmups.size + index, "warmup", weight, reps = reps),
                        )
                    }.toTypedArray(),
            )
        }

        /**
         * Checks a set off, filling empty values from the set's targets. Returns the field that is still
         * missing ("weight" or "reps") instead, so the screen can ask for it; the set then stays open.
         */
        fun toggle(
            block: StrengthBlock,
            set: StrengthSet,
        ): String? {
            val document = snapshot.value.document ?: return null
            val done = set.completedAt == null
            if (!done) {
                edit(setUpsert(block.id, set.copy(completedAt = null)))
                return null
            }
            val measure =
                document.context.exercises
                    .find { it.id == block.exerciseId }
                    ?.measure
            val weightKg = set.weightKg ?: set.targetWeightKg
            val reps = set.reps ?: set.targetReps
            if (measure in setOf("weight_reps", "weight_duration") && weightKg == null) return "weight"
            if (measure in setOf("weight_reps", "bodyweight_reps", "reps") && reps == null) return "reps"
            val op =
                setUpsert(
                    block.id,
                    set.copy(completedAt = Instant.now().toString(), weightKg = weightKg, reps = reps),
                )
            val prefs = document.context.preferences
            if (done && set.kind != "warmup" && prefs.autoStartRest) {
                val seconds =
                    block.restSeconds
                        ?: document.context.exercises
                            .find { it.id == block.exerciseId }
                            ?.preference
                            ?.restSeconds
                        ?: prefs.defaultRestSeconds
                edit(op, restEdit(seconds))
            } else {
                edit(op)
            }
            return null
        }

        fun pause(paused: Boolean) =
            edit(
                buildJsonObject {
                    put("type", "workout.update")
                    put("paused", paused)
                },
            )

        fun rest(seconds: Int) = edit(restEdit(seconds))

        fun finish(
            name: String,
            notes: String,
            feeling: Int?,
            complete: Boolean,
            onSaved: (String) -> Unit,
        ) = action("strength_finish_failed") {
            val workout = snapshot.value.document?.workout ?: return@action
            val now = Instant.now().toString()
            if (complete) {
                repository.edit(
                    workout.id,
                    workout.blocks.flatMap { block ->
                        block.sets.filter { it.completedAt == null }.map {
                            setUpsert(
                                block.id,
                                it.copy(completedAt = now),
                            )
                        }
                    },
                )
            }
            val result = repository.finish(workout.id, FinishStrength(now, name, notes.ifBlank { null }, feeling))
            result.workout.activityId?.let(onSaved)
        }

        fun discard() =
            action("strength_discard_failed") {
                snapshot.value.document
                    ?.workout
                    ?.id
                    ?.let { repository.discard(it) }
            }

        private fun edit(vararg ops: JsonObject) {
            val workoutId =
                snapshot.value.document
                    ?.workout
                    ?.id ?: return
            viewModelScope.launch {
                try {
                    repository.edit(workoutId, ops.toList())
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    _error.value = "strength_save_edits_failed"
                }
            }
        }

        private fun action(
            error: String,
            block: suspend () -> Unit,
        ) {
            if (!_busy.compareAndSet(expect = false, update = true)) return
            viewModelScope.launch {
                _error.value = null
                try {
                    block()
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    _error.value = error
                } finally {
                    _busy.value = false
                }
            }
        }

        private suspend fun recover(block: suspend () -> Unit) {
            try {
                block()
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                // Keep the cached workout available through a connection loss.
            }
        }
    }
