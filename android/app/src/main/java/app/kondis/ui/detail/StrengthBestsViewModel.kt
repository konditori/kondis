package app.kondis.ui.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.logFailure
import app.kondis.strength.ExerciseDetail
import app.kondis.strength.StrengthRepository
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.toActionError
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** A lift the lifter can pick: one with a heaviest set on record. */
data class LiftChoice(
    val id: String,
    val name: String,
)

data class StrengthBestsUiState(
    val lifts: List<LiftChoice> = emptyList(),
    val detail: ExerciseDetail? = null,
    /** The lift that was picked, to mark while [detail] is on the way. */
    val picked: String? = null,
    val loading: Boolean = true,
    val errorMessage: ActionError? = null,
)

@HiltViewModel
class StrengthBestsViewModel
    @Inject
    constructor(
        private val repository: StrengthRepository,
    ) : ViewModel() {
        private val mutableState = MutableStateFlow(StrengthBestsUiState())
        val state: StateFlow<StrengthBestsUiState> = mutableState.asStateFlow()

        private var requested: String? = null
        private var account: String? = null
        private var loadJob: Job? = null

        /**
         * Loads [exerciseId], or with none, the lift trained most lately, which the API lists first. The same lift
         * stays on screen while it loads again; for another one only the picker does.
         */
        fun load(exerciseId: String?) {
            val sameLift =
                exerciseId == requested || exerciseId ==
                    mutableState.value.detail
                        ?.exercise
                        ?.id
            requested = exerciseId
            loadJob?.cancel()
            loadJob =
                viewModelScope.launch {
                    mutableState.update {
                        StrengthBestsUiState(it.lifts, it.detail.takeIf { sameLift }, picked = exerciseId)
                    }
                    runCatching {
                        val current = repository.account()
                        // After signing in with another account, what is here belongs to someone else.
                        if (current != account) mutableState.value = StrengthBestsUiState(picked = exerciseId)
                        account = current
                        coroutineScope { loadLift(exerciseId) }
                    }.logFailure(TAG, "Could not load strength best efforts")
                        .onSuccess { mutableState.value = it }
                        .onFailure { error ->
                            mutableState.update { it.copy(loading = false, errorMessage = error.toActionError()) }
                        }
                }
        }

        private suspend fun CoroutineScope.loadLift(exerciseId: String?): StrengthBestsUiState {
            val detail = exerciseId?.let { async { repository.exerciseDetail(it) } }
            // The picker is an extra: the lift still shows when the list fails.
            val bests = runCatching { repository.bests() }.logFailure(TAG, "Could not load the lift list")
            val lifts =
                bests
                    .getOrNull()
                    ?.filter { it.heaviest != null }
                    ?.map { LiftChoice(it.exercise.id, it.exercise.name) }
            val id = exerciseId ?: lifts?.firstOrNull()?.id
            val loaded = detail?.await() ?: id?.let { repository.exerciseDetail(it) }
            // A lift with no record yet is not in the list, so add it to keep the picker showing it.
            val choices =
                (lifts ?: mutableState.value.lifts).let { list ->
                    if (loaded == null || list.any { it.id == loaded.exercise.id }) {
                        list
                    } else {
                        list + LiftChoice(loaded.exercise.id, loaded.exercise.name)
                    }
                }
            if (loaded == null) {
                val _ = bests.getOrThrow()
            }
            return StrengthBestsUiState(lifts = choices, detail = loaded, loading = false)
        }
    }

private const val TAG = "KondisStrengthBests"
