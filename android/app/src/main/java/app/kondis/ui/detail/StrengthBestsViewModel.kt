package app.kondis.ui.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.logFailure
import app.kondis.strength.ExerciseDetail
import app.kondis.strength.StrengthRepository
import app.kondis.ui.feed.userMessage
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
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
    val loading: Boolean = true,
    val errorMessage: String? = null,
)

@HiltViewModel
class StrengthBestsViewModel
    @Inject
    constructor(
        private val repository: StrengthRepository,
    ) : ViewModel() {
        private val mutableState = MutableStateFlow(StrengthBestsUiState())
        val state: StateFlow<StrengthBestsUiState> = mutableState.asStateFlow()

        /** Loads [exerciseId], or with none, the lift trained most lately, which the API lists first. */
        fun load(exerciseId: String?) {
            viewModelScope.launch {
                mutableState.value = mutableState.value.copy(loading = true, errorMessage = null)
                runCatching {
                    coroutineScope { loadLift(exerciseId) }
                }.logFailure(TAG, "Could not load strength best efforts")
                    .onSuccess { mutableState.value = it }
                    .onFailure { error ->
                        mutableState.value =
                            mutableState.value.copy(loading = false, errorMessage = error.userMessage())
                    }
            }
        }

        private suspend fun CoroutineScope.loadLift(exerciseId: String?): StrengthBestsUiState {
            val detail = exerciseId?.let { async { repository.exerciseDetail(it) } }
            // The picker is an extra: the lift still shows when the list fails.
            val lifts =
                runCatching { repository.bests() }
                    .logFailure(TAG, "Could not load the lift list")
                    .getOrNull()
                    ?.filter { it.heaviest != null }
                    ?.map { LiftChoice(it.exercise.id, it.exercise.name) }
            val id = exerciseId ?: lifts?.firstOrNull()?.id
            val loaded = detail?.await() ?: id?.let { repository.exerciseDetail(it) }
            // A lift with no record yet is not in the list, so add it to keep the picker showing it.
            val choices =
                lifts.orEmpty().let { list ->
                    if (loaded == null || list.any { it.id == loaded.exercise.id }) {
                        list
                    } else {
                        list + LiftChoice(loaded.exercise.id, loaded.exercise.name)
                    }
                }
            if (lifts == null && loaded == null) error("Could not load your lifts")
            return StrengthBestsUiState(lifts = choices, detail = loaded, loading = false)
        }
    }

private const val TAG = "KondisStrengthBests"
