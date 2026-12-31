package app.kondis.ui.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.ActivityRepository
import app.kondis.data.logFailure
import app.kondis.model.MatchedRouteHistory
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.toActionError
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class MatchedRoutesUiState(
    val history: MatchedRouteHistory? = null,
    val loading: Boolean = false,
    val errorMessage: ActionError? = null,
)

@HiltViewModel
class MatchedRoutesViewModel
    @Inject
    constructor(
        private val repository: ActivityRepository,
    ) : ViewModel() {
        private val mutableState = MutableStateFlow(MatchedRoutesUiState())
        val state: StateFlow<MatchedRoutesUiState> = mutableState.asStateFlow()
        private var activityId: String? = null
        private var ownId: String? = null
        private var loadJob: Job? = null

        /** Called on every visit: coming back to the same activity keeps its routes on screen while they load again. */
        fun load(id: String) {
            // Screens share this view model, so another activity's routes must not show while these load.
            if (id != activityId) mutableState.value = MatchedRoutesUiState(loading = true)
            activityId = id
            loadJob?.cancel()
            loadJob =
                viewModelScope.launch {
                    mutableState.update { it.copy(loading = true, errorMessage = null) }
                    runCatching {
                        val current = repository.ownId()
                        // After signing in with another account, what is here belongs to someone else.
                        if (current != ownId) mutableState.value = MatchedRoutesUiState(loading = true)
                        ownId = current
                        repository.matchedRoutes(id)
                    }.logFailure(TAG, "Could not load matched routes")
                        .onSuccess { history -> mutableState.value = MatchedRoutesUiState(history = history) }
                        .onFailure { error ->
                            mutableState.update { it.copy(loading = false, errorMessage = error.toActionError()) }
                        }
                }
        }
    }

private const val TAG = "KondisRoutes"
