package app.kondis.ui.feed

import android.graphics.Bitmap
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
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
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
    val refreshing: Boolean = false,
    val loadingMore: Boolean = false,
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
        private val activities = search.flatMapLatest(repository::activities)
        private val live = MutableStateFlow<List<StrengthLiveActivity>>(emptyList())

        val state: StateFlow<FeedUiState> =
            combine(
                activities,
                search,
                meta,
                repository.queuedWorkouts(),
                live,
            ) { activities, query, meta, queuedWorkouts, live ->
                FeedUiState(
                    activities = activities,
                    search = query,
                    total = meta.total,
                    nextCursor = meta.nextCursor,
                    refreshing = meta.refreshing,
                    loadingMore = meta.loadingMore,
                    errorMessage = meta.errorMessage,
                    queuedWorkouts = queuedWorkouts,
                    showSyncComplete = meta.syncRequested && queuedWorkouts.isEmpty(),
                    liveStrength = if (query.isBlank()) live else emptyList(),
                )
            }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), FeedUiState())

        init {
            viewModelScope.launch {
                events.observeStrength().collect { event ->
                    if (event.type == "connected" || event.type == "live-strength.updated") {
                        refreshLive()
                        if (event.type == "live-strength.updated") refresh()
                    }
                }
            }
            viewModelScope.launch {
                search.debounce(350).distinctUntilChanged().collect { refresh() }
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
        }

        fun refresh() {
            if (meta.value.refreshing) return
            viewModelScope.launch {
                meta.update { it.copy(refreshing = true, errorMessage = null) }
                runCatching { repository.refresh(search.value) }
                    .logFailure(TAG, "Could not refresh the feed")
                    .onSuccess { page -> meta.update { it.copy(total = page.total, nextCursor = page.nextCursor) } }
                    .onFailure { error -> meta.update { it.copy(errorMessage = error.userMessage()) } }
                meta.update { it.copy(refreshing = false) }
            }
        }

        private suspend fun refreshLive() {
            runCatching { strength.liveActivities() }
                .logFailure(TAG, "Could not load live workouts")
                .onSuccess { live.value = it }
        }

        fun loadMore() {
            val cursor = meta.value.nextCursor ?: return
            if (meta.value.loadingMore) return
            viewModelScope.launch {
                meta.update { it.copy(loadingMore = true, errorMessage = null) }
                runCatching { repository.loadMore(cursor, search.value) }
                    .logFailure(TAG, "Could not load more of the feed")
                    .onSuccess { page -> meta.update { it.copy(total = page.total, nextCursor = page.nextCursor) } }
                    .onFailure { error -> meta.update { it.copy(errorMessage = error.userMessage()) } }
                meta.update { it.copy(loadingMore = false) }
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
            viewModelScope.launch {
                val remainsQueued = repository.syncQueuedWorkouts()
                if (remainsQueued) {
                    repository.requestQueuedWorkoutSync()
                }
            }
        }

        suspend fun loadImage(path: String): Bitmap? = repository.loadActivityImage(path)
    }

internal fun Throwable.userMessage(): String =
    when (this) {
        is java.net.ConnectException -> "Can't reach your Kondis server"
        is java.net.UnknownHostException -> "Server hostname couldn't be resolved"
        is java.net.SocketTimeoutException -> "The server took too long to respond"
        else -> failureReason()
    }

private const val TAG = "KondisFeed"
