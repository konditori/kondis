package app.kondis.ui.admin

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.JobAdminRepository
import app.kondis.data.logFailure
import app.kondis.data.remote.AllJobStatusResponse
import app.kondis.data.remote.JobHistoryEntryResponse
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.toActionError
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import javax.inject.Inject

data class JobQueuesUiState(
    val queues: AllJobStatusResponse? = null,
    val history: List<JobHistoryEntryResponse> = emptyList(),
    val loading: Boolean = true,
    val errorMessage: ActionError? = null,
)

@HiltViewModel
class JobQueuesViewModel
    @Inject
    constructor(
        private val repository: JobAdminRepository,
    ) : ViewModel() {
        private val mutableState = MutableStateFlow(JobQueuesUiState())

        /** Polls the server only while a screen shows it: this view model outlives the screen. */
        val state: StateFlow<JobQueuesUiState> =
            channelFlow {
                launch {
                    while (isActive) {
                        refresh(silent = mutableState.value.queues != null)
                        delay(5_000)
                    }
                }
                mutableState.collect(::send)
            }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), JobQueuesUiState())

        fun refresh() {
            viewModelScope.launch { refresh(silent = false) }
        }

        /** An error stays on screen until a refresh works. */
        private suspend fun refresh(silent: Boolean) {
            if (!silent) mutableState.value = mutableState.value.copy(loading = true)
            runCatching { repository.snapshot() }
                .logFailure(TAG, "Could not load job queues")
                .onSuccess { snapshot ->
                    mutableState.value =
                        mutableState.value.copy(
                            queues = snapshot.queues,
                            history = snapshot.history,
                            loading = false,
                            errorMessage = null,
                        )
                }.onFailure { error ->
                    if (!silent) {
                        mutableState.value =
                            mutableState.value.copy(loading = false, errorMessage = error.toActionError())
                    }
                }
        }
    }

private const val TAG = "KondisJobQueues"
