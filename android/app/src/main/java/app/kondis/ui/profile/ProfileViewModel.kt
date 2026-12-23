package app.kondis.ui.profile

import android.graphics.Bitmap
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.ActivityRepository
import app.kondis.data.SocialRepository
import app.kondis.data.logFailure
import app.kondis.model.Activity
import app.kondis.model.MonthTotals
import app.kondis.model.PersonSearchResult
import app.kondis.model.ProfileRecords
import app.kondis.model.byMonth
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.toActionError
import app.kondis.ui.feed.userMessage
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.YearMonth
import java.time.ZoneId
import javax.inject.Inject

data class ProfileUiState(
    val person: PersonSearchResult? = null,
    val own: Boolean = false,
    val loading: Boolean = true,
    val errorMessage: String? = null,
    val records: ProfileRecords? = null,
    val activities: List<Activity> = emptyList(),
    val totals: Map<YearMonth, MonthTotals> = emptyMap(),
    val nextCursor: String? = null,
    val loadingMore: Boolean = false,
    val loadMoreFailed: Boolean = false,
    val busy: Boolean = false,
    /** A follow or block action that failed. */
    val actionError: ActionError? = null,
) {
    /** Whether the log and records are open to the viewer: always on your own page, else only when following. */
    val canView: Boolean
        get() =
            own ||
                person?.relation?.let { it.following && !it.blockedByViewer && !it.blockedViewer } == true
}

@HiltViewModel
class ProfileViewModel
    @Inject
    constructor(
        private val repository: SocialRepository,
        private val activities: ActivityRepository,
    ) : ViewModel() {
        private val mutableState = MutableStateFlow(ProfileUiState())
        val state: StateFlow<ProfileUiState> = mutableState.asStateFlow()
        private var requestedId: String? = null
        private var userId: String? = null
        private var loadJob: Job? = null

        /** Loads the profile of [id], or of the signed-in account when it is null. */
        fun load(id: String?) {
            if (requestedId == id && userId != null) return
            // Screens can share this view model, so another person's page must not show while this one loads.
            mutableState.value = ProfileUiState()
            requestedId = id
            userId = null
            refresh()
        }

        fun refresh() {
            loadJob?.cancel()
            loadJob =
                viewModelScope.launch {
                    mutableState.update { it.copy(loading = true, errorMessage = null) }
                    runCatching {
                        val ownId = repository.ownId()
                        val target = requestedId ?: ownId
                        userId = target
                        val person = repository.person(target)
                        val own = target == ownId
                        mutableState.update { it.copy(person = person, own = own) }
                        if (mutableState.value.canView) {
                            loadContent(target)
                        } else {
                            mutableState.update {
                                it.copy(
                                    records = null,
                                    activities = emptyList(),
                                    totals = emptyMap(),
                                    nextCursor = null,
                                )
                            }
                        }
                    }.logFailure(TAG, "Could not load profile").onFailure { error ->
                        mutableState.update { it.copy(errorMessage = error.userMessage()) }
                    }
                    mutableState.update { it.copy(loading = false) }
                }
        }

        private suspend fun loadContent(id: String) =
            coroutineScope {
                val page = async { repository.activities(id) }
                // Records and totals decorate the log, so a failure in either leaves the log standing.
                val records =
                    async {
                        runCatching {
                            repository.records(
                                id,
                            )
                        }.logFailure(TAG, "Could not load records").getOrNull()
                    }
                val totals =
                    async {
                        runCatching { repository.totals(id, ZoneId.systemDefault().id).byMonth() }
                            .logFailure(TAG, "Could not load monthly totals")
                            .getOrNull()
                    }
                val first = page.await()
                mutableState.update {
                    it.copy(
                        activities = first.activities,
                        nextCursor = first.nextCursor,
                        loadMoreFailed = false,
                        records = records.await(),
                        totals = totals.await().orEmpty(),
                    )
                }
            }

        fun loadMore() {
            val id = userId ?: return
            val current = mutableState.value
            val cursor = current.nextCursor ?: return
            if (current.loadingMore || current.loading) return
            viewModelScope.launch {
                mutableState.update { it.copy(loadingMore = true, loadMoreFailed = false) }
                runCatching { repository.activities(id, cursor) }
                    .logFailure(TAG, "Could not load more activities")
                    .onSuccess { page ->
                        mutableState.update { state ->
                            val known = state.activities.mapTo(HashSet()) { it.id }
                            state.copy(
                                activities = state.activities + page.activities.filter { it.id !in known },
                                nextCursor = page.nextCursor,
                            )
                        }
                    }.onFailure { mutableState.update { it.copy(loadMoreFailed = true) } }
                mutableState.update { it.copy(loadingMore = false) }
            }
        }

        fun toggleFollow() {
            val person = mutableState.value.person ?: return
            act("could_not_update_follow_request") {
                when {
                    person.relation.following -> repository.unfollow(person.user.id)
                    person.relation.outgoingRequest -> repository.cancelFollowRequest(person.user.id)
                    else -> repository.follow(person.user.id)
                }
            }
        }

        fun toggleBlock() {
            val person = mutableState.value.person ?: return
            act("could_not_update_block") {
                if (person.relation.blockedByViewer) {
                    repository.unblock(person.user.id)
                } else {
                    repository.block(person.user.id)
                }
            }
        }

        private fun act(
            errorKey: String,
            action: suspend () -> Unit,
        ) {
            if (mutableState.value.busy) return
            viewModelScope.launch {
                mutableState.update { it.copy(busy = true, actionError = null) }
                runCatching { action() }
                    .logFailure(TAG, "Profile action failed ($errorKey)")
                    .onSuccess {
                        mutableState.update { it.copy(busy = false) }
                        refresh()
                    }.onFailure { error ->
                        mutableState.update { it.copy(busy = false, actionError = error.toActionError(errorKey)) }
                    }
            }
        }

        suspend fun loadImage(
            path: String,
            size: IntSize?,
        ): Bitmap? = activities.loadActivityImage(path, size)
    }

private const val TAG = "KondisProfile"
