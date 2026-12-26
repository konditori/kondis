package app.kondis.strength

import android.content.Context
import androidx.annotation.VisibleForTesting
import androidx.room.withTransaction
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkQuery
import app.kondis.data.local.KondisDatabase
import app.kondis.data.logFailure
import app.kondis.data.remote.KondisApi
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.remote.RealtimeActivityEvent
import app.kondis.data.settings.AppSettings
import app.kondis.data.settings.SettingsRepository
import app.kondis.location.DeviceLocation
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import retrofit2.HttpException
import java.io.IOException
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.time.Duration.Companion.seconds

data class StrengthSnapshot(
    val document: StrengthDocument? = null,
    val catalog: StrengthCatalog = StrengthCatalog(),
)

@Singleton
class StrengthRepository
    @Inject
    constructor(
        private val db: KondisDatabase,
        private val apiFactory: KondisApiFactory,
        private val settings: SettingsRepository,
        private val notifications: StrengthNotifications,
        private val deviceLocation: DeviceLocation,
        @ApplicationContext private val context: Context,
    ) {
        private val dao = db.strengthDao()
        private val sync = Mutex()
        private val gymSaves = Mutex()

        /** Queues syncs. It lives as long as the app, unlike the screens that edits come from. */
        @VisibleForTesting
        internal val queueing = CoroutineScope(SupervisorJob() + Dispatchers.Default)

        /** The workout whose edits were sent without reading back what the server made of them. Guarded by [sync]. */
        private var unread: String? = null

        /**
         * Workouts this process has queued a position for. The cache shows the position as soon as it is queued, and
         * keeps it once the server has it; this also stops a resend to a server too old to store it.
         */
        private val located = mutableSetOf<String>()

        /** The catalog last read or written, and its text: it is large, and most changes leave it as it is. */
        @Volatile
        private var decodedCatalog: Pair<String, StrengthCatalog>? = null

        fun observe(account: String): Flow<StrengthSnapshot> =
            dao.observe(account).map(::decode).flowOn(Dispatchers.Default)

        suspend fun liveActivities() =
            apiFactory.create(signedIn()).liveStrengthActivities().filter {
                it.strength !=
                    null
            }

        suspend fun liveWorkout(id: String) = apiFactory.create(signedIn()).liveStrengthWorkout(id)

        suspend fun bests() = apiFactory.create(signedIn()).strengthBests()

        suspend fun exerciseDetail(id: String) = apiFactory.create(signedIn()).strengthExerciseDetail(id)

        suspend fun refreshCatalog() =
            coroutineScope {
                val settings = signedIn()
                val account = checkNotNull(settings.accountKey)
                val api = apiFactory.create(settings)
                val exercises = async { api.strengthExercises() }
                val routines = async { api.strengthRoutines() }
                val history = async { api.strengthHistory() }
                val catalog = StrengthCatalog(exercises.await(), routines.await(), history.await().workouts)
                db.withTransaction {
                    val current = decode(dao.get(account))
                    save(account, current.copy(catalog = catalog.copy(contexts = current.catalog.contexts)))
                }
            }

        /**
         * Reads the active workout from the server. After an [event], only if it brings news: the event about this
         * phone's own edit waits here until the edit's answer is cached, and then says nothing new.
         */
        suspend fun refreshActive(event: RealtimeActivityEvent? = null) =
            sync.withLock {
                val settings = signedIn()
                val account = checkNotNull(settings.accountKey)
                if (event != null && !event.isNewsFor(cached(account).document?.workout)) return@withLock
                val api = apiFactory.create(settings)
                val fresh = api.activeStrength().active
                db.withTransaction { merge(account, fresh) }
                updateNotification(account)
            }

        /** Starts a workout, or opens the one already active elsewhere; the answer is its id. */
        suspend fun start(
            routineId: String? = null,
            repeatWorkoutId: String? = null,
        ): String =
            sync.withLock {
                val settings = signedIn()
                val account = checkNotNull(settings.accountKey)
                val api = apiFactory.create(settings)
                val now = Instant.now()
                val input =
                    StartStrength(
                        strengthId(),
                        now.toString(),
                        ZoneId
                            .systemDefault()
                            .rules
                            .getOffset(now)
                            .totalSeconds / 60,
                        routineId,
                        repeatWorkoutId,
                    )
                val document =
                    try {
                        api.startStrength(input)
                    } catch (error: HttpException) {
                        if (error.code() != 409) throw error
                        api.activeStrength().active ?: throw error
                    }
                db.withTransaction { merge(account, document) }
                updateNotification(account)
                document.workout.id
            }

        /**
         * Finds where the active workout [workoutId] is done and queues it as an edit, so it syncs like any other and
         * is retried offline. Does nothing once the workout has a position, without location permission, or when no
         * fix comes; the workout screen then tries again.
         */
        suspend fun locate(workoutId: String) {
            val account = checkNotNull(signedIn().accountKey)
            if (!wantsLocation(account, workoutId) || !deviceLocation.permitted()) return
            val position = deviceLocation.current() ?: return
            storeEdits {
                val snapshot = decode(dao.get(account))
                if (!wantsLocation(snapshot, workoutId)) return@storeEdits
                enqueue(account, snapshot, listOf(locationEdit(position)))
                synchronized(located) { located += workoutId }
            }
        }

        private suspend fun wantsLocation(
            account: String,
            workoutId: String,
        ) = wantsLocation(cached(account), workoutId)

        private fun wantsLocation(
            snapshot: StrengthSnapshot,
            workoutId: String,
        ) = needsLocation(snapshot.document?.workout, workoutId, synchronized(located) { located.toSet() })

        suspend fun addExercise(
            id: String,
            copy: Boolean,
        ) {
            val settings = signedIn()
            val account = checkNotNull(settings.accountKey)
            val cached = cached(account)
            val workout = cached.document?.workout ?: return
            val exerciseContext =
                cached.catalog.contexts[id] ?: try {
                    apiFactory.create(settings).strengthExerciseContext(id)
                } catch (error: CancellationException) {
                    throw error
                } catch (error: IOException) {
                    logFailure(TAG, "Could not load the exercise's history; adding it without", error)
                    null
                } catch (error: HttpException) {
                    logFailure(TAG, "Could not load the exercise's history; adding it without", error)
                    null
                }
            storeEdits {
                val current = decode(dao.get(account))
                val document = current.document?.takeIf { it.workout.id == workout.id } ?: return@storeEdits
                val exercise =
                    exerciseContext?.exercise ?: current.catalog.exercises.find { it.id == id }
                        ?: return@storeEdits
                val block =
                    StrengthBlock(strengthId(), id, (document.workout.blocks.maxOfOrNull { it.position } ?: 0.0) + 1)
                val previous = exerciseContext?.previous ?: document.context.previous.find { it.exerciseId == id }
                val copied =
                    previous?.sets.orEmpty().takeIf { copy }.orEmpty().mapIndexed { index, set ->
                        StrengthSet(
                            strengthId(),
                            index + 1.0,
                            set.kind,
                            set.weightKg,
                            set.enteredUnit,
                            set.reps,
                            set.durationSeconds,
                            set.distanceM,
                            // Last time's effort is the one to aim for, not one this set was done at.
                            targetRpe = set.rpe ?: set.rir?.let { (10.0 - it).coerceAtLeast(1.0) },
                        )
                    }
                val unit = workoutUnit(document.workout, settings.unitSystem.weightUnit)
                val sets = copied.ifEmpty { listOf(StrengthSet(strengthId(), 1.0, enteredUnit = unit)) }
                val catalog =
                    if (exerciseContext ==
                        null
                    ) {
                        current.catalog
                    } else {
                        current.catalog.copy(
                            contexts =
                                current.catalog.contexts + (id to exerciseContext),
                        )
                    }
                val nextContext =
                    document.context.copy(
                        exercises = (document.context.exercises + exercise).distinctBy { it.id },
                        previous = (document.context.previous + listOfNotNull(previous)).distinctBy { it.exerciseId },
                        bests =
                            (
                                document.context.bests +
                                    listOfNotNull(
                                        exerciseContext?.bests,
                                    )
                            ).distinctBy { it.exerciseId },
                    )
                enqueue(
                    account,
                    current.copy(document = document.copy(context = nextContext), catalog = catalog),
                    listOf(blockUpsert(block)) + sets.map { setUpsert(block.id, it) },
                )
            }
        }

        suspend fun edit(
            workoutId: String,
            ops: List<JsonObject>,
        ) {
            val account = checkNotNull(signedIn().accountKey)
            storeEdits {
                val snapshot = decode(dao.get(account))
                if (snapshot.document?.workout?.id == workoutId) enqueue(account, snapshot, ops)
            }
            updateNotification(account)
        }

        suspend fun finish(
            id: String,
            input: FinishStrength,
        ): StrengthDocument =
            sync.withLock {
                val settings = signedIn()
                val account = checkNotNull(settings.accountKey)
                val api = apiFactory.create(settings)
                sendPending(api, account, id)
                val finished = api.finishStrength(id, input)
                db.withTransaction {
                    val current = decode(dao.get(account))
                    dao.clear(account, id)
                    val history = (listOf(finished.workout) + current.catalog.history).distinctBy { it.id }
                    save(account, StrengthSnapshot(null, current.catalog.copy(history = history)))
                }
                updateNotification(account)
                finished
            }

        suspend fun discard(id: String) =
            sync.withLock {
                val settings = signedIn()
                val account = checkNotNull(settings.accountKey)
                apiFactory.create(settings).discardStrength(id)
                db.withTransaction {
                    dao.clear(account, id)
                    val current = decode(dao.get(account))
                    if (current.document?.workout?.id == id) save(account, current.copy(document = null))
                }
                updateNotification(account)
            }

        /** Turns the rest timer on or off, on the server and then on the cached workout. */
        suspend fun setRestTimer(on: Boolean) {
            val settings = signedIn()
            val account = checkNotNull(settings.accountKey)
            val saved = apiFactory.create(settings).updateStrengthPreferences(buildJsonObject { put("restTimer", on) })
            db.withTransaction {
                val current = decode(dao.get(account))
                val document = current.document ?: return@withTransaction
                save(
                    account,
                    current.copy(document = document.copy(context = document.context.copy(preferences = saved))),
                )
            }
        }

        /**
         * Saves the lifter's gyms. The cached workout takes them at once, so the calculator answers without waiting;
         * the server's answer then replaces them, or, when the save fails, the gyms from before come back.
         */
        suspend fun saveGyms(gyms: List<Gym>) =
            gymSaves.withLock {
                val settings = signedIn()
                val account = checkNotNull(settings.accountKey)
                val before = updatePreferences(account) { it.copy(gyms = gyms) } ?: return@withLock
                try {
                    val saved =
                        apiFactory
                            .create(settings)
                            .updateStrengthPreferences(
                                buildJsonObject { put("gyms", strengthJson.encodeToJsonElement(gyms)) },
                            )
                    updatePreferences(account) { saved }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    updatePreferences(account) { it.copy(gyms = before.gyms) }
                    throw error
                }
            }

        /** Changes the cached workout's preferences; the answer is what they were, or null with no workout. */
        private suspend fun updatePreferences(
            account: String,
            change: (StrengthPreferences) -> StrengthPreferences,
        ): StrengthPreferences? =
            db.withTransaction {
                val current = decode(dao.get(account))
                val document = current.document ?: return@withTransaction null
                val before = document.context.preferences
                save(
                    account,
                    current.copy(
                        document = document.copy(context = document.context.copy(preferences = change(before))),
                    ),
                )
                before
            }

        suspend fun syncPending() =
            sync.withLock {
                val settings = settings.settings.first()
                val account = settings.accountKey ?: return@withLock
                if (settings.accessToken == null) return@withLock
                val id = cached(account).document?.workout?.id ?: return@withLock
                val api = apiFactory.create(settings)
                // Every edit queues a sync, and the first one to run sends the edits of all.
                if (unread != id && dao.pending(account, id).isEmpty()) return@withLock
                unread = id
                try {
                    sendPending(api, account, id)
                } catch (error: HttpException) {
                    if (error.code() !in listOf(404, 409)) throw error
                    val current = api.activeStrength().active
                    if (current?.workout?.id == id) throw error
                    db.withTransaction { merge(account, current) }
                    updateNotification(account)
                    return@withLock
                }
                val document = api.strengthWorkout(id)
                db.withTransaction { merge(account, document.takeIf { it.workout.status == "active" }) }
                unread = null
                updateNotification(account)
            }

        suspend fun handleRestNotification(
            id: String,
            end: String,
            action: String,
        ) {
            val account =
                settings.settings
                    .first()
                    .takeIf { it.accessToken != null }
                    ?.accountKey ?: return
            val workout = cached(account).document?.workout ?: return
            if (workout.id != id || workout.restEndsAt != end || workout.pausedAt != null) return
            val remaining = Duration.between(Instant.now(), Instant.parse(end)).seconds
            when (action) {
                StrengthNotifications.REST_END -> if (remaining <= 0) notifications.restEnded(workout)
                StrengthNotifications.ADD_REST -> edit(id, listOf(restEdit((remaining + 30).coerceIn(0, 3600).toInt())))
                StrengthNotifications.SKIP_REST -> edit(id, listOf(restEdit(0)))
            }
        }

        /**
         * The idle alarm went off: ask "Are you still working out?" if that workout is still the active one. No events
         * arrive in the background, so the server is asked first; without an answer, the cached workout decides.
         */
        suspend fun handleIdleCheck(id: String) {
            val account =
                settings.settings
                    .first()
                    .takeIf { it.accessToken != null }
                    ?.accountKey ?: return
            runCatching { withTimeoutOrNull(IDLE_REFRESH) { refreshActive() } }
                .logFailure(TAG, "Could not check whether the workout is still active")
            val workout = cached(account).document?.workout ?: return
            if (workout.id == id) notifications.remindIdle(workout)
        }

        private suspend fun updateNotification(account: String) {
            notifications.update(cached(account).document?.workout)
        }

        private suspend fun sendPending(
            api: KondisApi,
            account: String,
            id: String,
        ) {
            while (true) {
                val batch = dao.pending(account, id).take(50)
                if (batch.isEmpty()) return
                api.applyStrengthOps(
                    id,
                    StrengthOps(batch.map { strengthJson.decodeFromString<JsonObject>(it.payload) }),
                )
                dao.acknowledge(account, id, batch.map { it.opId })
            }
        }

        private suspend fun enqueue(
            account: String,
            snapshot: StrengthSnapshot,
            ops: List<JsonObject>,
        ) {
            val document = snapshot.document ?: return
            val id = document.workout.id
            val queuedAt = dao.pending(account, id).lastOrNull()?.sequence ?: 0
            val firstTime = maxOf(System.currentTimeMillis(), queuedAt + 1)
            val entries =
                ops.mapIndexed { index, edit ->
                    val sequence = firstTime + index
                    val opId = strengthId()
                    val op =
                        buildJsonObject {
                            edit.forEach { (key, value) -> put(key, value) }
                            put("opId", opId)
                            put("at", Instant.ofEpochMilli(sequence).toString())
                        }
                    PendingStrengthOp(account, id, opId, sequence, op.toString())
                }
            val workout =
                entries.fold(
                    document.workout,
                ) { current, edit -> applyStrengthOp(current, strengthJson.decodeFromString(edit.payload)) }
            dao.enqueue(entries)
            save(account, snapshot.copy(document = document.copy(workout = workout)))
        }

        private suspend fun merge(
            account: String,
            fresh: StrengthDocument?,
        ) {
            val current = decode(dao.get(account))
            val previousId = current.document?.workout?.id
            if (previousId != null && previousId != fresh?.workout?.id) dao.clear(account, previousId)
            val document =
                fresh?.let { document ->
                    val pending = dao.pending(account, document.workout.id)
                    val workout =
                        pending.fold(
                            document.workout,
                        ) { workout, op -> applyStrengthOp(workout, strengthJson.decodeFromString(op.payload)) }
                    val extra = current.document?.context
                    val context =
                        document.context.copy(
                            exercises = (document.context.exercises + extra?.exercises.orEmpty()).distinctBy { it.id },
                            previous =
                                (document.context.previous + extra?.previous.orEmpty()).distinctBy {
                                    it.exerciseId
                                },
                            bests = (document.context.bests + extra?.bests.orEmpty()).distinctBy { it.exerciseId },
                        )
                    document.copy(workout = workout, context = context)
                }
            save(account, current.copy(document = document))
        }

        private suspend fun signedIn(): AppSettings =
            settings.settings.first().also {
                check(it.accountKey != null && it.accessToken != null) { "Sign in to log strength workouts" }
            }

        /** What the cache holds, for reading outside a transaction. */
        private suspend fun cached(account: String): StrengthSnapshot =
            withContext(Dispatchers.Default) { decode(dao.get(account)) }

        private fun decode(cache: StrengthCache?): StrengthSnapshot =
            StrengthSnapshot(
                cache?.document?.let { strengthJson.decodeFromString<StrengthDocument>(it) },
                cache?.catalog?.let(::decodeCatalog) ?: StrengthCatalog(),
            )

        private fun decodeCatalog(text: String): StrengthCatalog =
            decodedCatalog?.takeIf { it.first == text }?.second
                ?: strengthJson.decodeFromString<StrengthCatalog>(text).also { decodedCatalog = text to it }

        private fun encodeCatalog(catalog: StrengthCatalog): String =
            decodedCatalog?.takeIf { it.second === catalog }?.first
                ?: strengthJson.encodeToString(StrengthCatalog.serializer(), catalog).also {
                    decodedCatalog = it to catalog
                }

        private suspend fun save(
            account: String,
            snapshot: StrengthSnapshot,
        ) = dao.save(
            StrengthCache(
                account,
                snapshot.document?.let { strengthJson.encodeToString(StrengthDocument.serializer(), it) },
                encodeCatalog(snapshot.catalog),
            ),
        )

        /**
         * Stores edits and queues their sync. Leaving the screen between the two does not leave them without one, and
         * nobody waits for WorkManager.
         */
        private suspend fun storeEdits(store: suspend () -> Unit) =
            withContext(NonCancellable) {
                db.withTransaction { store() }
                val _ =
                    queueing.launch {
                        runCatching { requestSync() }.logFailure(TAG, "Could not queue a sync for the edit")
                    }
            }

        /**
         * Run this while the app shows: edits still waiting are sent when it opens, and after signing in. They wait for
         * the next try after a failure, or for good if the app was stopped before it queued their sync, if the sync ran
         * while signed out, or if the server refused them.
         */
        suspend fun sendWaitingEditsWhileShowing() {
            val _ =
                runCatching {
                    settings.settings
                        .map { settings -> settings.accountKey.takeIf { settings.accessToken != null } }
                        .distinctUntilChanged()
                        .collect { account -> if (account != null) sendWaitingEdits(account) }
                }.logFailure(TAG, "Could not send the waiting edits")
        }

        @VisibleForTesting
        internal suspend fun sendWaitingEdits(account: String) {
            if (dao.hasPending(account)) requestSync()
        }

        /**
         * Queues a sync, unless one has yet to start: that one sends every edit stored by then. After failures it waits
         * for up to five hours, so another tries at once. The first stays, and keeps trying as rarely as before.
         */
        private suspend fun requestSync() {
            val waiting = waitingSyncs(SYNC)
            if (waiting.isEmpty()) {
                enqueueSync(SYNC)
            } else if (waiting.any { it.runAttemptCount > 0 } && waitingSyncs(SYNC_NOW).isEmpty()) {
                enqueueSync(SYNC_NOW)
            }
        }

        /** The syncs called [name] that have yet to start; none if WorkManager cannot tell, as one too many does no harm. */
        private suspend fun waitingSyncs(name: String): List<WorkInfo> =
            runCatching {
                val query =
                    WorkQuery.Builder
                        .fromUniqueWorkNames(listOf(name))
                        .addStates(listOf(WorkInfo.State.ENQUEUED, WorkInfo.State.BLOCKED))
                        .build()
                WorkManager.getInstance(context).getWorkInfosFlow(query).first()
            }.logFailure(TAG, "Could not read the queued syncs").getOrDefault(emptyList())

        private fun enqueueSync(name: String) {
            val request =
                OneTimeWorkRequestBuilder<StrengthSyncWorker>()
                    .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
                    .addTag(name)
                    .build()
            WorkManager.getInstance(context).enqueueUniqueWork(name, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
        }
    }

private const val TAG = "KondisStrength"
private const val SYNC = "strength-ops"

/** The sync that tries once, while [SYNC] waits for its next try. */
internal const val SYNC_NOW = "strength-ops-now"

/** How long the idle reminder waits for the server; the alarm's receiver has about ten seconds in all. */
private val IDLE_REFRESH = 5.seconds
