package app.kondis.strength

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.logFailure
import app.kondis.data.remote.ActivityEventClient
import app.kondis.data.settings.SettingsRepository
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.toActionError
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import javax.inject.Inject

/** What the active-workout screen can ask for; the view model does the work, previews and tests stub it. */
interface StrengthActions {
    fun addExercise(
        id: String,
        copy: Boolean,
    )

    fun edit(
        block: StrengthBlock,
        updated: StrengthSet,
    )

    fun removeSet(id: String)

    /** Deletes the sets [remove] and adds [add] to [block], as one edit. */
    fun replaceSets(
        block: StrengthBlock,
        remove: List<String>,
        add: List<StrengthSet>,
    ) {
        remove.forEach(::removeSet)
        add.forEach { edit(block, it) }
    }

    fun removeExercise(id: String)

    /** Saves an exercise's own fields: its comment and its rest time. */
    fun editExercise(block: StrengthBlock)

    fun moveExercise(
        block: StrengthBlock,
        up: Boolean,
    )

    fun moveSet(
        block: StrengthBlock,
        set: StrengthSet,
        up: Boolean,
    )

    fun addSet(
        block: StrengthBlock,
        kind: String = "working",
    )

    fun toggle(
        block: StrengthBlock,
        set: StrengthSet,
    ): String?

    fun pause(paused: Boolean)

    fun rest(seconds: Int)

    /** Turns the rest timer on or off for every workout; off also stops a rest that runs. */
    fun restTimer(on: Boolean)

    /** Saves the lifter's gyms for the plate calculator, all of them. */
    fun saveGyms(gyms: List<Gym>)

    fun finish(
        name: String,
        notes: String,
        checkIn: StrengthCheckIn,
        complete: Boolean,
        onSaved: (String) -> Unit,
    )

    fun discard()

    /** Finds where the active workout is done, when it has no position yet. Safe to call again: it sends once. */
    fun locate()
}

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class StrengthViewModel
    @Inject
    constructor(
        private val repository: StrengthRepository,
        settings: SettingsRepository,
        events: ActivityEventClient,
    ) : ViewModel(),
        StrengthActions {
        /** Whose workout and lists [snapshot] holds. */
        private var shownAccount: String? = null

        val snapshot =
            settings.settings
                .map { it.accountKey }
                .distinctUntilChanged()
                .flatMapLatest { key ->
                    (key?.let(repository::observe) ?: flowOf(StrengthSnapshot())).onStart {
                        // Another account must not see the last one's while its own is read.
                        if (key != shownAccount) emit(StrengthSnapshot())
                        shownAccount = key
                    }
                }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), StrengthSnapshot())
        private val _busy = MutableStateFlow(false)
        val busy = _busy.asStateFlow()

        /** The lifter's own weight unit, "kg" or "lb", for sets nothing else decides. */
        private val appUnit =
            settings.settings
                .map { it.unitSystem.weightUnit }
                .stateIn(viewModelScope, SharingStarted.Eagerly, "kg")
        private val _error = MutableStateFlow<ActionError?>(null)
        val error = _error.asStateFlow()

        /** The position request running, so a second call while one waits for a fix does not start another. */
        private var locating: Job? = null

        /** The account signed in, once known, and the load of its exercises, routines and past workouts. */
        private var account: String? = null
        private var catalogLoad: Job? = null

        /** Whether the last load of the catalog went well. */
        private var catalogLoaded = false

        /** Whether the strength screen shows. */
        private var visible = false

        init {
            viewModelScope.launch {
                settings.settings
                    .map { settings -> settings.accountKey.takeIf { settings.accessToken != null } }
                    .distinctUntilChanged()
                    .collect { key ->
                        catalogLoad?.cancel()
                        catalogLoad = null
                        catalogLoaded = false
                        account = key
                        refreshCatalog()
                    }
            }
            viewModelScope.launch { recover("refresh the active workout") { repository.refreshActive() } }
            viewModelScope.launch {
                events.observeStrength().collect { event ->
                    if (event.type == "connected") {
                        refreshCatalogUnless { catalogLoaded }
                        recover("refresh the active workout") { repository.refreshActive() }
                    } else if (event.type == "strength-workout.updated") {
                        recover("refresh the active workout") { repository.refreshActive(event) }
                        // One finished here is among the past workouts already, and a hidden screen loads them later.
                        if (event.status == "finished" && visible) {
                            refreshCatalogUnless { !visible || isPast(event.activityId) }
                        }
                    }
                }
            }
        }

        /**
         * Whether the strength screen shows. Each visit loads the exercises, routines and past workouts again, since
         * they change on other devices without an event; those of the last time stay until then.
         */
        fun setVisible(visible: Boolean) {
            this.visible = visible
            if (visible) refreshCatalog()
        }

        /** Loads the catalog, unless that is under way. Before the account is known there is nothing to load. */
        private fun refreshCatalog() {
            if (account == null || catalogLoad?.isActive == true) return
            catalogLoad =
                viewModelScope.launch {
                    catalogLoaded = false
                    recover("refresh the exercise catalog") {
                        repository.refreshCatalog()
                        catalogLoaded = true
                    }
                }
        }

        /** Loads the catalog, unless it is [current] once the load under way has ended. */
        private fun refreshCatalogUnless(current: suspend () -> Boolean) {
            viewModelScope.launch {
                catalogLoad?.join()
                if (!current()) refreshCatalog()
            }
        }

        /** Whether the workout [id] is among the past ones here. */
        private suspend fun isPast(id: String): Boolean {
            val snapshot = repository.observe(account ?: return false).first()
            return snapshot.catalog.history.any { it.id == id }
        }

        fun start(
            routineId: String? = null,
            repeatId: String? = null,
        ) = action("strength_start_failed") {
            val id = repository.start(routineId, repeatId)
            // In the background: the workout is open already, and the position follows when the phone has one.
            locate(id)
        }

        override fun locate() {
            val workout = snapshot.value.document?.workout ?: return
            if (workout.location == null && workout.status == "active") locate(workout.id)
        }

        private fun locate(workoutId: String) {
            if (locating?.isActive == true) return
            locating =
                viewModelScope.launch { recover("find where the workout is done") { repository.locate(workoutId) } }
        }

        override fun addExercise(
            id: String,
            copy: Boolean,
        ) = action("strength_add_exercise_failed") { repository.addExercise(id, copy) }

        override fun edit(
            block: StrengthBlock,
            updated: StrengthSet,
        ) = edit(setUpsert(block.id, updated))

        override fun removeSet(id: String) = edit(removeStrengthItem("set.delete", id))

        override fun replaceSets(
            block: StrengthBlock,
            remove: List<String>,
            add: List<StrengthSet>,
        ) {
            val ops = remove.map { removeStrengthItem("set.delete", it) } + add.map { setUpsert(block.id, it) }
            if (ops.isNotEmpty()) edit(*ops.toTypedArray())
        }

        override fun removeExercise(id: String) = edit(removeStrengthItem("block.delete", id))

        override fun editExercise(block: StrengthBlock) = edit(blockUpsert(block))

        override fun moveExercise(
            block: StrengthBlock,
            up: Boolean,
        ) {
            val blocks =
                snapshot.value.document
                    ?.workout
                    ?.blocks ?: return
            val ops = moveBlockOps(blocks, block, up)
            if (ops.isNotEmpty()) edit(*ops.toTypedArray())
        }

        override fun moveSet(
            block: StrengthBlock,
            set: StrengthSet,
            up: Boolean,
        ) {
            val ops = moveSetOps(block, set, up)
            if (ops.isNotEmpty()) edit(*ops.toTypedArray())
        }

        override fun addSet(
            block: StrengthBlock,
            kind: String,
        ) {
            val last = block.sets.lastOrNull { it.kind == kind }
            val unit =
                last?.enteredUnit
                    ?: snapshot.value.document
                        ?.workout
                        ?.let { workoutUnit(it, appUnit.value) }
                    ?: appUnit.value
            val position =
                if (kind == "warmup") {
                    val first = block.sets.firstOrNull { it.kind != "warmup" }?.position ?: 1.0
                    ((last?.position ?: (first - 1)) + first) / 2
                } else {
                    (block.sets.lastOrNull()?.position ?: 0.0) + 1
                }
            edit(
                block,
                StrengthSet(strengthId(), position, kind, last?.weightKg, unit, last?.reps),
            )
        }

        /**
         * Checks a set off, filling empty values from the set's targets. Returns the field that is still
         * missing ("weight" or "reps") instead, so the screen can ask for it; the set then stays open.
         */
        override fun toggle(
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
            val completed = set.completed(Instant.now())
            if (measure in setOf("weight_reps", "weight_duration") && completed.weightKg == null) return "weight"
            if (measure in setOf("weight_reps", "bodyweight_reps", "reps") && completed.reps == null) return "reps"
            val op = setUpsert(block.id, completed)
            val prefs = document.context.preferences
            if (done && set.kind != "warmup" && prefs.restTimer && prefs.autoStartRest) {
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

        override fun pause(paused: Boolean) =
            edit(
                buildJsonObject {
                    put("type", "workout.update")
                    put("paused", paused)
                },
            )

        override fun rest(seconds: Int) = edit(restEdit(seconds))

        override fun restTimer(on: Boolean) {
            if (!on && snapshot.value.document
                    ?.workout
                    ?.restEndsAt != null
            ) {
                rest(0)
            }
            action("could_not_save_preferences") { repository.setRestTimer(on) }
        }

        override fun saveGyms(gyms: List<Gym>) {
            // Not [action]: a tap on a chip must not wait for the save before it, nor be dropped while one runs.
            viewModelScope.launch {
                try {
                    repository.saveGyms(gyms)
                    _error.value = null
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    fail("could_not_save_gyms", error)
                }
            }
        }

        override fun finish(
            name: String,
            notes: String,
            checkIn: StrengthCheckIn,
            complete: Boolean,
            onSaved: (String) -> Unit,
        ) = action("strength_finish_failed") {
            val workout = snapshot.value.document?.workout ?: return@action
            val now = Instant.now()
            if (complete) {
                repository.edit(workout.id, completeOpenSetOps(workout.blocks, now))
            }
            val result =
                try {
                    repository.finish(
                        workout.id,
                        FinishStrength(
                            endedAt = now.toString(),
                            name = name,
                            notes = notes.ifBlank { null },
                            feeling = checkIn.feeling,
                            sleep = checkIn.sleep,
                            calories = checkIn.calories,
                            stress = checkIn.stress,
                        ),
                    )
                } catch (error: Exception) {
                    // The workout goes on, so the sets checked off for the finish are open again.
                    if (complete) repository.edit(workout.id, reopenSetOps(workout.blocks))
                    throw error
                }
            result.workout.activityId?.let(onSaved)
        }

        override fun discard() =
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
                } catch (error: Exception) {
                    fail("strength_save_edits_failed", error)
                }
            }
        }

        private fun action(
            errorKey: String,
            block: suspend () -> Unit,
        ) {
            if (!_busy.compareAndSet(expect = false, update = true)) return
            viewModelScope.launch {
                _error.value = null
                try {
                    block()
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    fail(errorKey, error)
                } finally {
                    _busy.value = false
                }
            }
        }

        /** Shows [errorKey] with the reason [error] gives, and logs it, since the message alone cannot say why. */
        private fun fail(
            errorKey: String,
            error: Exception,
        ) {
            logFailure(TAG, "Strength action failed ($errorKey)", error)
            _error.value = error.toActionError(errorKey)
        }

        /** Runs [block], logging a failure; the cached workout stays available through a connection loss. */
        private suspend fun recover(
            what: String,
            block: suspend () -> Unit,
        ) {
            try {
                block()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                logFailure(TAG, "Could not $what", error)
            }
        }
    }

private const val TAG = "KondisStrength"
