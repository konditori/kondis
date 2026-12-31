package app.kondis.ui.feed

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.ActivityRepository
import app.kondis.data.PageResult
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

        /** The account the feed was last on the screen for. This view model outlives a sign-out. */
        private var viewerId: String? = null

        /** Whether the feed is on the screen, at or near its start. */
        private var nearTop = false

        /** Whether the reader is further down in the feed. Still true while another screen covers it. */
        private var scrolledDown = false

        /** When the server last answered with the feed, by the clock that also counts while the phone sleeps. */
        private var loadedAt: Long? = null

        /** The refresh that [refreshIfOld] started. */
        private var quietRefresh: Job? = null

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
                    if (event.type == "connected") {
                        refreshLive()
                        refreshIfOld()
                    }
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
                        if (!waitsForStart()) refresh()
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
            quietRefresh?.cancel()
            viewModelScope.launch {
                meta.update { it.copy(refreshing = true, errorMessage = null) }
                runCatching { repository.refresh(search.value) }
                    .logFailure(TAG, "Could not refresh the feed")
                    .onSuccess { page -> page?.let(::showPage) }
                    .onFailure { error -> meta.update { it.copy(errorMessage = error.userMessage()) } }
                meta.update { it.copy(refreshing = false) }
            }
        }

        private fun showPage(page: PageResult) {
            loadedAt = SystemClock.elapsedRealtime()
            meta.update { it.copy(total = page.total, nextCursor = page.nextCursor, pageFailed = false) }
        }

        /** The feed is on the screen, at or near its start or further down, with [viewerId] signed in. */
        fun setNearTop(
            nearTop: Boolean,
            viewerId: String?,
        ) {
            this.nearTop = nearTop
            scrolledDown = !nearTop
            val changed = this.viewerId != null && this.viewerId != viewerId
            this.viewerId = viewerId
            if (changed) {
                meta.update { FeedMeta(refreshing = it.refreshing) }
                viewModelScope.launch { refreshAgain() }
            } else {
                refreshIfOld()
            }
        }

        /** The feed is not on the screen any more. */
        fun hide() {
            nearTop = false
        }

        /**
         * Loads the feed again if it is not new any more: nothing tells of activities that come while the app is
         * away. Nobody asked for it, so it shows no spinner and no error. Only near the start, because it leaves the
         * first page of the feed, and not during a search, which loads the feed when it is cleared.
         */
        private fun refreshIfOld() {
            val old =
                meta.value.errorMessage != null ||
                    loadedAt?.let { SystemClock.elapsedRealtime() - it >= FRESH_MILLIS } == true
            if (!old || !nearTop || search.value.isNotBlank()) return
            if (meta.value.refreshing || meta.value.loadingMore || quietRefresh?.isActive == true) return
            quietRefresh =
                viewModelScope.launch {
                    // A workout that finished meanwhile is in the feed asked for after this. The events' connection
                    // would load the feed again for it.
                    if (live.value.isNotEmpty()) loadLive()
                    // The page that is loading belongs below the feed as it is now.
                    runCatching { repository.refresh { nearTop && !meta.value.loadingMore } }
                        .logFailure(TAG, "Could not refresh the feed")
                        .onSuccess { page ->
                            page?.let(::showPage)
                            meta.update { it.copy(errorMessage = null) }
                        }
                }
        }

        /**
         * Whether an activity that is new in the feed waits until its start comes into view, where [refreshIfOld] then
         * loads it. Loading the feed again leaves only the first page, and further down the reader would lose the place.
         * A refresh that is running does that anyway, and a search keeps its cards.
         */
        private fun waitsForStart(): Boolean {
            if (!scrolledDown || meta.value.refreshing || search.value.isNotBlank()) return false
            // It may have been asked for too early to have the activity.
            quietRefresh?.cancel()
            if (loadedAt != null) loadedAt = SystemClock.elapsedRealtime() - FRESH_MILLIS
            return true
        }

        private suspend fun refreshForNewActivity() {
            if (!waitsForStart()) refreshAgain()
        }

        private suspend fun refreshLive() {
            if (loadLive()) refreshForNewActivity()
        }

        /** Loads the live workouts, and returns whether one that was shown has finished. */
        private suspend fun loadLive(): Boolean =
            runCatching { strength.liveActivities() }
                .logFailure(TAG, "Could not load live workouts")
                .map { current ->
                    live.value.any { shown -> current.none { it.id == shown.id } }.also { live.value = current }
                }.getOrDefault(false)

        /** Shows what an event says about a live workout, and only asks the server for one it does not know yet. */
        private suspend fun showLive(update: StrengthLiveActivity) {
            val known = live.value.any { it.id == update.id }
            when {
                update.status == "ended" || update.status == "discarded" -> {
                    live.update { shown -> shown.filter { it.id != update.id } }
                    if (update.status == "ended") refreshForNewActivity()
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
            val query = search.value
            viewModelScope.launch {
                meta.update { it.copy(loadingMore = true, errorMessage = null) }
                val result =
                    runCatching { repository.loadMore(cursor, query) }
                        .logFailure(TAG, "Could not load more of the feed")
                // In one step: the feed asks for the next page as soon as it sees the new cursor.
                meta.update { current ->
                    val feed = current.copy(loadingMore = false)
                    // The page belongs below the feed that it was asked for, not below another search.
                    if (query != search.value || cursor != current.nextCursor) return@update feed
                    result.fold(
                        { feed.copy(total = it.total, nextCursor = it.nextCursor, pageFailed = false) },
                        { feed.copy(errorMessage = it.userMessage(), pageFailed = true) },
                    )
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

/** How long the feed counts as new. */
private const val FRESH_MILLIS = 60_000L

private const val TAG = "KondisFeed"
