package app.kondis.ui.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.ActivityRepository
import app.kondis.data.logFailure
import app.kondis.model.BestEffortHistory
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

data class BestEffortsUiState(
    val history: BestEffortHistory? = null,
    val loading: Boolean = true,
    val errorMessage: ActionError? = null,
)

@HiltViewModel
class BestEffortsViewModel
    @Inject
    constructor(
        private val repository: ActivityRepository,
    ) : ViewModel() {
        private val mutableState = MutableStateFlow(BestEffortsUiState())
        val state: StateFlow<BestEffortsUiState> = mutableState.asStateFlow()
        private var loadJob: Job? = null
        private var ownId: String? = null

        fun load(
            sport: String,
            type: String,
        ) {
            loadJob?.cancel()
            loadJob =
                viewModelScope.launch {
                    // Another effort of the same sport keeps the list in place while it loads, so the chips hold still.
                    mutableState.update { current ->
                        BestEffortsUiState(history = current.history?.takeIf { it.sport == sport }, loading = true)
                    }
                    runCatching {
                        val current = repository.ownId()
                        // After signing in with another account, what is here belongs to someone else.
                        if (current != ownId) mutableState.value = BestEffortsUiState()
                        ownId = current
                        repository.bestEfforts(sport, type)
                    }.logFailure(TAG, "Could not load best efforts")
                        .onSuccess { history ->
                            mutableState.value = BestEffortsUiState(history = history, loading = false)
                        }.onFailure { error ->
                            mutableState.update { current ->
                                BestEffortsUiState(
                                    // The chips stay, to try another effort, but not the other effort's list.
                                    history =
                                        current.history?.let {
                                            if (it.type == type) it else it.copy(type = type, efforts = emptyList())
                                        },
                                    loading = false,
                                    errorMessage = error.toActionError(),
                                )
                            }
                        }
                }
        }
    }

private const val TAG = "KondisBestEfforts"
