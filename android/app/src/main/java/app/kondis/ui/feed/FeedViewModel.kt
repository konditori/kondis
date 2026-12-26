package app.kondis.ui.feed

import android.graphics.Bitmap
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.ActivityRepository
import app.kondis.data.QueuedWorkout
import app.kondis.data.failureReason
import app.kondis.data.logFailure
import app.kondis.data.remote.ActivityEventClient
import app.kondis.model.Activity
import app.kondis.strength.StrengthLiveActivity
import app.kondis.strength.StrengthRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class FeedUiState(
    val activities: List<Activity> = emptyList(),
    val search: String = "",
    val total: Int? = null,
    val nextCursor: String? = null,
    /** Whether the cache holds more activities than these. */
    val moreCached: Boolean = false,
    val refreshing: Boolean = false,
    val loadingMore: Boolean = false,
    /** Whether the server's next page failed, the last time it was asked for. */
    val pageFailed: Boolean = false,
    val errorMessage: String? = null,
    val queuedWorkouts: List<QueuedWorkout> = emptyList(),
    val showSyncComplete: Boolean = false,
    val liveStrength: List<StrengthLiveActivity> = emptyList(),
)

private data class FeedMeta(
    val total: Int? = null,
    val nextCursor: String? = null,
    val refreshing: Boolean = false,
    val loadingMore: Boolean = false,
    val pageFailed: Boolean = false,
    val errorMessage: String? = null,
    val syncRequested: Boolean = false,
)

@OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
@HiltViewModel
class FeedViewModel
    @Inject
    constructor(
        private val repository: ActivityRepository,
        private val strength: StrengthRepository,
        events: ActivityEventClient,
    ) : ViewModel() {
        private val search = MutableStateFlow("")
        private val meta = MutableStateFlow(FeedMeta())
        private var sync: Job? = null

        /** How many cached activities to read; grows as the reader nears the end of them. */
        private val limit = MutableStateFlow(INITIAL_LIMIT)
        private val cached = search.flatMapLatest { repository.activities(it, limit) }
        private val live = MutableStateFlow<List<StrengthLiveActivity>>(emptyList())

        val state: StateFlow<FeedUiState> =
            combine(
                cached,
                search,
                meta,
                repository.queuedWorkouts(),
                live,
            ) { cached, query, meta, queuedWorkouts, live ->
                FeedUiState(
                    activities = cached.activities,
                    search = query,
                    total = meta.total,
                    nextCursor = meta.nextCursor,
                    moreCached = cached.more,
                    refreshing = meta.refreshing,
                    loadingMore = meta.loadingMore,
                    pageFailed = meta.pageFailed,
                    errorMessage = meta.errorMessage,
                    queuedWorkouts = queuedWorkouts,
                    showSyncComplete = meta.syncRequested && queuedWorkouts.isEmpty(),
                    liveStrength = if (query.isBlank()) live else emptyList(),
                )
            }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), FeedUiState())

        init {
            viewModelScope.launch {
                events.observeStrength().collect { event ->
                    if (event.type == "connected") refreshLive()
                    event.live?.let { showLive(it) }
                }
            }
            viewModelScope.launch {
                // Only typing waits for a pause; the first load is asked for at once.
                var pause = 0L
                search.debounce { pause.also { pause = 350 } }.distinctUntilChanged().collectLatest { refreshAgain() }
            }
            viewModelScope.launch {
                var hadQueuedWorkouts = false
                repository.queuedWorkouts().collect { queuedWorkouts ->
                    if (queuedWorkouts.isNotEmpty()) {
                        hadQueuedWorkouts = true
                    } else if (hadQueuedWorkouts) {
                        meta.update { it.copy(syncRequested = true) }
                        refresh()
                    }
                }
            }
        }

        fun setSearch(value: String) {
            search.value = value.take(200)
            limit.value = INITIAL_LIMIT
        }

        fun refresh() {
            if (meta.value.refreshing) return
            viewModelScope.launch {
                meta.update { it.copy(refreshing = true, errorMessage = null) }
                runCatching { repository.refresh(search.value) }
                    .logFailure(TAG, "Could not refresh the feed")
                    .onSuccess { page ->
                        meta.update { it.copy(total = page.total, nextCursor = page.nextCursor, pageFailed = false) }
                    }.onFailure { error -> meta.update { it.copy(errorMessage = error.userMessage()) } }
                meta.update { it.copy(refreshing = false) }
            }
        }

        private suspend fun refreshLive() {
            runCatching { strength.liveActivities() }
                .logFailure(TAG, "Could not load live workouts")
                .onSuccess { current ->
                    val finishedMeanwhile = live.value.any { shown -> current.none { it.id == shown.id } }
                    live.value = current
                    if (finishedMeanwhile) refreshAgain()
                }
        }

        /** Shows what an event says about a live workout, and only asks the server for one it does not know yet. */
        private suspend fun showLive(update: StrengthLiveActivity) {
            val known = live.value.any { it.id == update.id }
            when {
                update.status == "ended" || update.status == "discarded" -> {
                    live.update { shown -> shown.filter { it.id != update.id } }
                    if (update.status == "ended") refreshAgain()
                }

                known -> {
                    live.update { shown ->
                        shown.map {
                            if (it.id == update.id) it.copy(status = update.status, strength = update.strength) else it
                        }
                    }
                }

                else -> {
                    refreshLive()
                }
            }
        }

        /** Refreshes after a running refresh, which has an older search or is too early to have a finished workout. */
        private suspend fun refreshAgain() {
            meta.first { !it.refreshing }
            refresh()
        }

        /** Shows more of the feed: what the cache still holds first, then the server's next page. */
        fun loadMore() {
            if (state.value.moreCached) {
                limit.update { it + ActivityRepository.FEED_PAGE_SIZE }
                return
            }
            val cursor = meta.value.nextCursor ?: return
            if (meta.value.loadingMore) return
            limit.update { it + ActivityRepository.FEED_PAGE_SIZE }
            viewModelScope.launch {
                meta.update { it.copy(loadingMore = true, errorMessage = null) }
                runCatching { repository.loadMore(cursor, search.value) }
                    .logFailure(TAG, "Could not load more of the feed")
                    .onSuccess { page ->
                        // In one step: the feed asks for the next page as soon as it sees the new cursor.
                        meta.update {
                            it.copy(
                                total = page.total,
                                nextCursor = page.nextCursor,
                                loadingMore = false,
                                pageFailed = false,
                            )
                        }
                    }.onFailure { error ->
                        meta.update {
                            it.copy(errorMessage = error.userMessage(), loadingMore = false, pageFailed = true)
                        }
                    }
            }
        }

        fun setLiked(
            id: String,
            liked: Boolean,
        ) {
            viewModelScope.launch {
                runCatching { repository.setLiked(id, liked) }
                    .logFailure(TAG, "Could not change the like")
                    .onFailure { error -> meta.update { it.copy(errorMessage = error.userMessage()) } }
            }
        }

        fun syncQueuedWorkouts() {
            meta.update { it.copy(syncRequested = true) }
            // Each would wait for the one before, and then try an unreachable server once more.
            if (sync?.isActive == true) return
            sync =
                viewModelScope.launch {
                    val remainsQueued = repository.syncQueuedWorkouts()
                    if (remainsQueued) {
                        repository.requestQueuedWorkoutSync()
                    }
                }
        }

        suspend fun loadImage(
            path: String,
            size: IntSize?,
        ): Bitmap? = repository.loadActivityImage(path, size)
    }

internal fun Throwable.userMessage(): String =
    when (this) {
        is java.net.ConnectException -> "Can't reach your Kondis server"
        is java.net.UnknownHostException -> "Server hostname couldn't be resolved"
        is java.net.SocketTimeoutException -> "The server took too long to respond"
        else -> failureReason()
    }

/** Two pages: more than fills any screen. */
private const val INITIAL_LIMIT = 2 * ActivityRepository.FEED_PAGE_SIZE

private const val TAG = "KondisFeed"
