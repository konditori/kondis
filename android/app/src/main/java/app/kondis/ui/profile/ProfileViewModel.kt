package app.kondis.ui.profile

import android.graphics.Bitmap
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.ActivityRepository
import app.kondis.data.SocialRepository
import app.kondis.data.logFailure
import app.kondis.model.Activity
import app.kondis.model.ActivityPage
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
        private var loadMoreJob: Job? = null

        /**
         * Loads the profile of [id], or of the signed-in account when it is null. Called on every visit: coming back
         * to the same page keeps it on screen while it is brought up to date.
         */
        fun load(id: String?) {
            // Screens can share this view model, so another person's page must not show while this one loads.
            if (requestedId != id) {
                mutableState.value = ProfileUiState()
                requestedId = id
                userId = null
            }
            refresh()
        }

        fun refresh() {
            loadJob?.cancel()
            // A page still on its way belongs to the log this replaces.
            loadMoreJob?.cancel()
            loadJob =
                viewModelScope.launch {
                    mutableState.update { it.copy(loading = true, errorMessage = null, loadingMore = false) }
                    runCatching {
                        val ownId = repository.ownId()
                        val target = requestedId ?: ownId
                        // Your own page belongs to someone else after signing in with another account.
                        if (userId != null && userId != target) mutableState.value = ProfileUiState()
                        userId = target
                        if (target == ownId) return@runCatching loadOwn(target)
                        val person = repository.person(target)
                        mutableState.update { it.copy(person = person, own = false) }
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

        /** Your own page is always open to you, so its log need not wait for who you are. */
        private suspend fun loadOwn(id: String) =
            coroutineScope {
                val person =
                    async {
                        runCatching { repository.person(id) }
                            .onSuccess { person -> mutableState.update { it.copy(person = person, own = true) } }
                    }
                val content = runCatching { loadContent(id) }
                val _ = person.await().getOrThrow()
                content.getOrThrow()
            }

        /** Shows the log, the records and the totals each as they come. */
        private suspend fun loadContent(id: String) =
            coroutineScope {
                // Records and totals decorate the log, so a failure in either leaves the log standing.
                launch {
                    runCatching { repository.records(id) }
                        .logFailure(TAG, "Could not load records")
                        .onSuccess { records -> mutableState.update { it.copy(records = records) } }
                }
                launch {
                    runCatching { repository.totals(id, ZoneId.systemDefault().id).byMonth() }
                        .logFailure(TAG, "Could not load monthly totals")
                        .onSuccess { totals -> mutableState.update { it.copy(totals = totals) } }
                }
                val first = loadedPages(id)
                mutableState.update {
                    it.copy(activities = first.activities, nextCursor = first.nextCursor, loadMoreFailed = false)
                }
            }

        /** The log from its start, as far as it is on screen already, so a refresh does not lose the reader's place. */
        private suspend fun loadedPages(id: String): ActivityPage {
            val shown = mutableState.value.activities.size
            var page = repository.activities(id)
            while (page.activities.size < shown) {
                val next = repository.activities(id, page.nextCursor ?: break)
                page = next.copy(activities = (page.activities + next.activities).distinctBy { it.id })
            }
            return page
        }

        fun loadMore() {
            val id = userId ?: return
            val current = mutableState.value
            val cursor = current.nextCursor ?: return
            // Without the person there is no page for the log to show on.
            if (current.loadingMore || current.loading || current.person == null) return
            loadMoreJob =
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
