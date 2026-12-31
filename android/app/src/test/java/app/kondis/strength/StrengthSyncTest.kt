package app.kondis.strength

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Looper
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.CoroutineWorker
import androidx.work.ListenableWorker
import androidx.work.RunnableScheduler
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkQuery
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.impl.WorkManagerImpl
import app.kondis.data.FakeAndroidKeyStore
import app.kondis.data.auth.DynamicClientRegistrar
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.di.AppModule
import app.kondis.location.DeviceLocation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.time.Instant
import java.util.Collections
import java.util.IdentityHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.random.Random
import kotlin.time.Duration
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds

/**
 * How the edits of a strength workout reach the server, with the app's own WorkManager on a clock that the test moves.
 * From Android 11 on, WorkManager remembers the network of the tests before, hence Android 9.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], application = Application::class)
class StrengthSyncTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val threads = Executors.newCachedThreadPool()

    /** The requests that the server is answering. */
    private val answering = AtomicInteger()

    @Volatile
    private var now = 1_800_000_000_000
    private var online = true
    private val toldOnline = Collections.newSetFromMap(IdentityHashMap<ConnectivityManager.NetworkCallback, Boolean>())

    /** The server: the edits it took for each account in order, each id once as the real one does. */
    private val taken = mapOf("a" to CopyOnWriteArrayList<JsonObject>(), "b" to CopyOnWriteArrayList())
    private val repeated = AtomicInteger()
    private val requests = CopyOnWriteArrayList<String>()

    @Volatile
    private var down = false

    /** Takes the edits, but the answer gets lost. */
    @Volatile
    private var loseAnswers = false

    @Volatile
    private var refuse = false

    /** Requests for a workout of another account than the one signed in with them. */
    private val strange = CopyOnWriteArrayList<String>()

    /** Holds back the answer to edits, which the server has taken by then. */
    @Volatile
    private var answerEdits = CountDownLatch(0)

    /** Holds back the answer to reading the workout, the last request of a sync. */
    @Volatile
    private var answerRead = CountDownLatch(0)

    private val server =
        MockWebServer().apply {
            dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        answering.incrementAndGet()
                        return try {
                            answer(request)
                        } finally {
                            answering.decrementAndGet()
                        }
                    }
                }
            start()
        }
    private val url = server.url("/").toString().trimEnd('/')
    private val session = SecureSessionStore(context.also { FakeAndroidKeyStore.install() })
    private val client = OkHttpClient()
    private val json = AppModule.provideJson()
    private val settings = SettingsRepository(context, session)
    private val api =
        KondisApiFactory(client, json, ExternalAuthManager(context, session, DynamicClientRegistrar(client, json)))
    private val database = Room.inMemoryDatabaseBuilder(context, KondisDatabase::class.java).build()
    private val dao = database.strengthDao()
    private var account = "a"
    private var number = 0
    private lateinit var app: Process

    /** The app as Android starts it. It can be stopped at any moment, and what it was doing then never goes on. */
    private inner class Process {
        @Volatile
        var alive = true

        /** What is under way: edits, tasks of WorkManager and syncs. */
        val busy = AtomicInteger()
        val syncs = CopyOnWriteArrayList<Long>()
        val scope = CoroutineScope(Dispatchers.Default)
        private val timers = mutableListOf<Pair<Long, Runnable>>()
        private val executor =
            Executor { task ->
                busy.incrementAndGet()
                threads.execute {
                    if (alive) task.run()
                    busy.decrementAndGet()
                }
            }
        val repository =
            StrengthRepository(
                database,
                api,
                settings,
                StrengthNotifications(context),
                DeviceLocation(context),
                context,
            )
        val work: WorkManagerImpl =
            WorkManagerImpl(
                context,
                Configuration
                    .Builder()
                    .setExecutor(executor)
                    .setTaskExecutor(executor)
                    .setClock { now }
                    .setRunnableScheduler(
                        object : RunnableScheduler {
                            override fun scheduleWithDelay(
                                delayInMillis: Long,
                                runnable: Runnable,
                            ) {
                                synchronized(timers) { timers += now + delayInMillis to runnable }
                            }

                            override fun cancel(runnable: Runnable) {
                                synchronized(timers) { timers.removeAll { it.second === runnable } }
                            }
                        },
                    ).setWorkerFactory(
                        object : WorkerFactory() {
                            override fun createWorker(
                                appContext: Context,
                                workerClassName: String,
                                workerParameters: WorkerParameters,
                            ) = worker(appContext, workerParameters)
                        },
                    ).build(),
            )

        private fun worker(
            context: Context,
            parameters: WorkerParameters,
        ): ListenableWorker =
            object : CoroutineWorker(context, parameters) {
                override suspend fun doWork(): Result {
                    syncs += now
                    busy.incrementAndGet()
                    try {
                        val result = StrengthSyncWorker(applicationContext, parameters, repository).doWork()
                        if (alive) return result
                    } finally {
                        busy.decrementAndGet()
                    }
                    awaitCancellation()
                }
            }

        /** Whether an edit is stored whose sync is not queued yet. */
        fun queueing() =
            repository.queueing.coroutineContext.job.children
                .any { it.isActive }

        /** The next timer that is due by [time], and when. */
        fun due(time: Long): Pair<Long, Runnable>? =
            synchronized(timers) {
                timers.filter { it.first <= time }.minByOrNull { it.first }?.also { timers.remove(it) }
            }
    }

    @Before
    fun setUp() {
        runBlocking {
            for (name in taken.keys) {
                val document = strengthJson.encodeToString(StrengthDocument.serializer(), document(name))
                val catalog = strengthJson.encodeToString(StrengthCatalog.serializer(), StrengthCatalog())
                dao.save(StrengthCache(key(name), document, catalog))
            }
            settings.setServerUrl(url)
        }
        signIn("a")
        start()
    }

    @After
    fun tearDown() {
        answerEdits.countDown()
        answerRead.countDown()
        settle()
        stop()
        WorkManagerImpl.setDelegate(null)
        client.dispatcher.executorService.shutdown()
        server.close()
        database.close()
        threads.shutdown()
        assertEquals(emptyList<String>(), strange)
    }

    private fun answer(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath.removePrefix("/api/v1/strength/workouts/")
        requests += "${request.method} $path"
        val name = path.substringBefore("/ops").removePrefix("own-")
        if (request.headers["X-Kondis-Authorization"] != "Bearer token-$name") {
            strange += requests.last()
            return MockResponse(code = 404)
        }
        if (down) return MockResponse(code = 503)
        if (!path.endsWith("/ops")) {
            answerRead.await(20, TimeUnit.SECONDS)
            return MockResponse(body = strengthJson.encodeToString(StrengthDocument.serializer(), document(name)))
        }
        if (refuse) return MockResponse(code = 400)
        val edits = taken.getValue(name)
        // One request at a time for each workout, as the real server locks it.
        synchronized(edits) {
            for (op in strengthJson
                .parseToJsonElement(request.body!!.utf8())
                .jsonObject
                .getValue("ops")
                .jsonArray) {
                val known = edits.any { it["opId"] == op.jsonObject["opId"] }
                if (known) repeated.incrementAndGet() else edits += op.jsonObject
            }
        }
        answerEdits.await(20, TimeUnit.SECONDS)
        if (loseAnswers) return MockResponse.Builder().onResponseStart(SocketEffect.ShutdownConnection).build()
        return MockResponse(body = """{"revision":${edits.size},"applied":[]}""")
    }

    /** The workout as the server has it. */
    private fun document(name: String): StrengthDocument {
        val block = StrengthBlock("block", "squat", 1.0, sets = List(3) { StrengthSet("set-$it", it + 1.0) })
        val edits = taken.getValue(name).toList()
        val workout = StrengthWorkout("own-$name", "Legs", "active", START, blocks = listOf(block))
        return StrengthDocument(edits.fold(workout, ::applyStrengthOp).copy(revision = edits.size), StrengthContext())
    }

    private fun key(name: String) = "$url|user-$name"

    private fun signIn(name: String) {
        account = name
        runBlocking { settings.setSession("token-$name", "user-$name", "user") }
    }

    private fun signOut() = runBlocking { settings.setAccessToken(null) }

    private fun start() {
        app = Process()
        WorkManagerImpl.setDelegate(app.work)
        settle()
        // As Android's JobScheduler does with the jobs it has for the app.
        app.work.workTaskExecutor.executeOnTaskThread { app.work.rescheduleEligibleWork() }
        settle()
    }

    private fun stop() {
        app.alive = false
        app.scope.cancel()
        app.repository.queueing.cancel()
    }

    private suspend fun edit(weight: Int) {
        val set = StrengthSet("set-${weight % 3}", weight % 3 + 1.0, weightKg = weight.toDouble())
        val app = app
        app.busy.incrementAndGet()
        try {
            app.repository.edit("own-$account", listOf(setUpsert("block", set)))
        } finally {
            app.busy.decrementAndGet()
        }
    }

    private fun tap() {
        runBlocking { edit(++number) }
        await("the sync to be queued") { !app.queueing() }
    }

    private fun pending(name: String = account) = runBlocking { dao.pending(key(name), "own-$name") }

    private fun weight(op: JsonObject) =
        op
            .getValue("weightKg")
            .jsonPrimitive.content
            .toDouble()
            .toInt()

    private fun weights(name: String = account) = taken.getValue(name).map(::weight)

    /** The workout as the phone shows it. */
    private fun shown(name: String) =
        strengthJson
            .decodeFromString<StrengthDocument>(runBlocking { dao.get(key(name)) }!!.document!!)
            .workout

    private fun jobs(): List<WorkInfo> =
        app.work
            .getWorkInfos(
                WorkQuery.fromStates(WorkInfo.State.ENQUEUED, WorkInfo.State.BLOCKED, WorkInfo.State.RUNNING),
            ).get()

    private fun sends() = requests.count { it.endsWith("/ops") }

    /** Tells WorkManager about the network. Robolectric itself tells it nothing. */
    private fun announceNetwork() {
        val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = connectivity.activeNetwork ?: return
        val capabilities = ShadowNetworkCapabilities.newInstance()
        shadowOf(capabilities).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        shadowOf(capabilities).addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        for (listener in shadowOf(connectivity).networkCallbacks) {
            if (online && toldOnline.add(listener)) {
                listener.onCapabilitiesChanged(network, capabilities)
            } else if (!online && toldOnline.remove(listener)) {
                listener.onLost(network)
            }
        }
    }

    private fun await(
        what: String,
        done: () -> Boolean,
    ) {
        val until = System.nanoTime() + 30.seconds.inWholeNanoseconds
        while (!done()) {
            check(System.nanoTime() < until) { "Waited too long for $what; $requests" }
            shadowOf(Looper.getMainLooper()).idle()
            announceNetwork()
            Thread.sleep(1)
        }
    }

    /** Lets everything happen that is due now. */
    private fun settle() {
        var quiet = 0
        await("quiet") {
            quiet = if (answering.get() + app.busy.get() == 0 && !app.queueing()) quiet + 1 else 0
            quiet >= 4 && (!app.alive || jobs().none { it.state == WorkInfo.State.RUNNING })
        }
    }

    private fun pass(time: Duration) {
        val until = now + time.inWholeMilliseconds
        while (true) {
            val (at, timer) = app.due(until) ?: break
            now = maxOf(now, at)
            timer.run()
            settle()
        }
        now = until
    }

    /** Opens the app, or shows it again. */
    private fun open() {
        runBlocking { app.repository.sendWaitingEdits(key(account)) }
        settle()
    }

    private fun failOnce() {
        down = true
        tap()
        settle()
        down = false
        assertEquals(1, sends())
        assertEquals(1, jobs().single().runAttemptCount)
    }

    @Test
    fun `an edit does not wait for the next try of the one before`() {
        failOnce()
        tap()
        settle()
        assertEquals(listOf(1, 2), weights())
        assertEquals(emptyList<PendingStrengthOp>(), pending())
        // The sync that failed finds nothing left to send.
        val before = requests.size
        pass(1.hours)
        assertEquals(before, requests.size)
        assertEquals(emptyList<WorkInfo>(), jobs())
    }

    @Test
    fun `opening the app sends the edits that wait`() {
        failOnce()
        open()
        assertEquals(listOf(1), weights())
        val before = requests.size
        open()
        assertEquals(before, requests.size)
    }

    @Test
    fun `edits made without a network share one sync`() {
        online = false
        settle()
        repeat(100) { tap() }
        assertEquals(1, jobs().size)
        online = true
        await("the sync") { jobs().isEmpty() }
        assertEquals((1..100).toList(), weights())
        // Two times fifty edits, and the workout.
        assertEquals(3, requests.size)
        assertEquals(1, app.syncs.size)
    }

    @Test
    fun `edits made while an earlier one is being sent follow it, and the last one counts`() {
        answerEdits = CountDownLatch(1)
        tap()
        await("the first edit") { sends() == 1 }
        // The second and the third change the same set.
        val weights = listOf(20, 50)
        weights.forEach { runBlocking { edit(it) } }
        assertEquals(1, sends())
        answerEdits.countDown()
        settle()
        assertEquals(listOf(1) + weights, weights())
        assertEquals(0, repeated.get())
        assertEquals(emptyList<PendingStrengthOp>(), pending())
        val sets =
            document("a")
                .workout.blocks
                .single()
                .sets
        assertEquals(50.0, sets.single { it.id == "set-2" }.weightKg)
        assertEquals(sets, shown("a").blocks.single().sets)
    }

    @Test
    fun `an account change while an edit is being sent sends it for its own account only`() {
        answerEdits = CountDownLatch(1)
        tap()
        tap()
        await("the edits") { sends() == 1 }
        signIn("b")
        tap()
        answerEdits.countDown()
        settle()
        assertEquals(listOf(3), weights("b"))
        signIn("a")
        open()
        assertEquals(listOf(1, 2), weights("a"))
        assertEquals(emptyList<PendingStrengthOp>(), pending("a") + pending("b"))
    }

    @Test
    fun `edits made while a sync is about to end are sent by the next`() {
        answerRead = CountDownLatch(1)
        tap()
        await("the last request") { requests.size == 2 }
        repeat(5) { tap() }
        assertEquals(2, jobs().size)
        answerRead.countDown()
        settle()
        assertEquals((1..6).toList(), weights())
        assertEquals(2, sends())
    }

    @Test
    fun `an unreachable server is asked once for each edit, and in the background as rarely as without them`() {
        down = true
        val start = now
        // Ten minutes in which the lifter does something every twenty seconds, then a day without the phone.
        repeat(30) {
            tap()
            settle()
            pass(20.seconds)
        }
        assertTrue("${app.syncs.size} syncs", app.syncs.size <= 30 + 5)
        assertTrue("${jobs()}", jobs().size == 1)
        val before = app.syncs.size
        pass(24.hours)
        // WorkManager's own times after a first try at the start: 30 s, then twice as long each time, up to 5 hours.
        val expected = generateSequence(30.seconds) { it + minOf(it + 30.seconds, 5.hours) }.filter { it > 10.minutes }
        assertEquals(
            expected.takeWhile { it < 24.hours + 10.minutes }.toList(),
            app.syncs.drop(before).map { (it - start).milliseconds },
        )
        // Opening the app asks once, and changes nothing about these times.
        val next = jobs().single().nextScheduleTimeMillis
        repeat(3) { open() }
        assertEquals(before + expected.takeWhile { it < 24.hours + 10.minutes }.count() + 3, app.syncs.size)
        assertEquals(next, jobs().single().nextScheduleTimeMillis)
        down = false
        tap()
        settle()
        assertEquals((1..31).toList(), weights())
    }

    @Test
    fun `leaving the screen right after an edit does not leave it without a sync`() {
        repeat(20) {
            val leaving = CoroutineScope(Dispatchers.Default)
            // Counted here: a wait that starts before the edit does would find the last one, and stop this one too soon.
            val weight = ++number
            leaving.launch { edit(weight) }
            await("the edit") { pending().isNotEmpty() || number in weights() }
            leaving.cancel()
            settle()
            Thread.sleep(5)
            settle()
            assertEquals((1..number).toList(), weights())
        }
    }

    @Test
    fun `an app stopped before it queued the sync sends the edit when it is opened`() {
        // WorkManager does nothing any more, but the edit is still stored.
        app.alive = false
        app.scope.launch { edit(++number) }
        await("the edit") { pending().size == 1 }
        stop()
        start()
        assertEquals(emptyList<WorkInfo>(), jobs())
        open()
        assertEquals(listOf(1), weights())
    }

    @Test
    fun `an edit whose answer was lost is applied once`() {
        loseAnswers = true
        tap()
        settle()
        stop()
        start()
        loseAnswers = false
        tap()
        settle()
        assertEquals(listOf(1, 2), weights())
        assertTrue(repeated.get() > 0)
        assertEquals(emptyList<PendingStrengthOp>(), pending())
    }

    @Test
    fun `a refused edit keeps its place, and is tried again only by the next edit or opening`() {
        refuse = true
        tap()
        settle()
        pass(24.hours)
        assertEquals(1, requests.size)
        repeat(3) { open() }
        tap()
        settle()
        pass(24.hours)
        assertEquals(5, requests.size)
        refuse = false
        open()
        assertEquals(listOf(1, 2), weights())
    }

    @Test
    fun `edits wait for their own account`() {
        failOnce()
        signOut()
        pass(1.hours)
        assertEquals(1, requests.size)
        signIn("b")
        tap()
        settle()
        assertEquals(emptyList<Int>(), weights("a"))
        assertEquals(listOf(2), weights("b"))
        signOut()
        val showing = app.scope.launch { app.repository.sendWaitingEditsWhileShowing() }
        signIn("a")
        await("the edit") { weights("a") == listOf(1) }
        showing.cancel()
        settle()
        assertEquals(listOf(2), weights("b"))
    }

    @Test
    fun `edits take none of the app's threads while WorkManager does not answer`() {
        app.alive = false
        // More edits than Dispatchers.Default has threads.
        val edits = Runtime.getRuntime().availableProcessors() + 2
        val stored = CountDownLatch(1)
        app.scope.launch {
            repeat(edits) { edit(++number) }
            repeat(edits) { withContext(Dispatchers.Default) {} }
            stored.countDown()
        }
        // Waits outside of those threads, as they could not end the wait if they were taken.
        assertTrue(stored.await(20, TimeUnit.SECONDS))

        stop()
        start()
        open()
        assertEquals((1..edits).toList(), weights())
    }

    @Test
    fun `an edit does not hang on a WorkManager that does not answer`() {
        // It takes tasks, and never runs them. Finishing a workout waits for its last edit to be stored.
        app.alive = false
        runBlocking { withTimeout(20.seconds) { edit(++number) } }
        stop()
        start()
        open()
        assertEquals(listOf(1), weights())
    }

    @Test
    fun `an edit is stored and sent later when WorkManager fails`() {
        app.work.workDatabase.close()
        tap()
        assertEquals(1, pending().size)
        stop()
        WorkManagerImpl.setDelegate(null)
        start()
        open()
        assertEquals(listOf(1), weights())
    }

    @Test
    fun `whatever happens, every edit is sent once and in order`() = repeat(SEEDS) { randomEvents(it) }

    /** Plays random events, brings everything back, opens the app, and compares what arrived with what was tapped. */
    private fun randomEvents(seed: Int) {
        val random = Random(seed)
        val log = mutableListOf<String>()
        val tapped = taken.mapValues { (name, _) -> weights(name).toMutableList() }

        /** Edits may be without a sync: the app was stopped in between, they were refused, or it ran signed out. */
        var orphans = false

        fun stored(weight: Int) =
            pending().any { weight(strengthJson.decodeFromString(it.payload)) == weight } || weight in weights()

        fun startTaps(count: Int) =
            List(count) {
                val weight = ++number
                tapped.getValue(account) += weight
                app.scope.launch { edit(weight) }
                weight
            }

        repeat(EVENTS) {
            val event = random.nextInt(100)
            log += "$event"
            when {
                event < 40 -> {
                    // One or more at once, over whatever is still under way.
                    startTaps(random.nextInt(1, 4)).forEach { weight -> await("the edit") { stored(weight) } }
                }

                event < 50 -> {
                    down = !down
                }

                event < 55 -> {
                    loseAnswers = !loseAnswers
                }

                event < 60 -> {
                    refuse = !refuse
                    orphans = true
                }

                event < 68 -> {
                    online = !online
                    announceNetwork()
                }

                event < 80 -> {
                    settle()
                    pass(random.nextInt(1, 1_200).seconds)
                }

                event < 88 -> {
                    // Android stops the app at any moment, also in the middle of an edit.
                    val calm = random.nextBoolean()
                    if (calm) settle()
                    val started = if (calm) emptyList() else startTaps(1)
                    Thread.sleep(random.nextLong(4), random.nextInt(1_000_000))
                    app.alive = false
                    started.forEach { weight -> await("the edit") { stored(weight) } }
                    stop()
                    start()
                    orphans = orphans || !calm
                }

                event < 94 -> {
                    settle()
                    signOut()
                    orphans = true
                    settle()
                    if (random.nextBoolean()) pass(random.nextInt(1, 120).seconds)
                    signIn(if (random.nextInt(3) == 0) "b" else "a")
                }

                else -> {
                    open()
                }
            }
            if (!orphans && random.nextInt(4) == 0) {
                Thread.sleep(10)
                settle()
                assertTrue(
                    "seed $seed, $log: ${pending().size} edits and no sync",
                    pending().isEmpty() || jobs().isNotEmpty(),
                )
            }
        }

        online = true
        down = false
        loseAnswers = false
        refuse = false
        settle()
        for (name in taken.keys) {
            signIn(name)
            open()
            // Nothing is left behind, but a sync cut short twice waits for its next try.
            pass(6.hours)
            val label = "seed $seed, account $name, $log, ${jobs().map {
                "${it.state} ${it.runAttemptCount} ${it.tags}"
            }}"
            assertEquals(label, tapped.getValue(name).sorted(), weights(name).sorted())
            val order = taken.getValue(name).map { Instant.parse(it.getValue("at").jsonPrimitive.content) }
            assertEquals(label, order.sorted(), order)
            assertEquals(label, emptyList<PendingStrengthOp>(), pending(name))
            assertEquals(label, document(name).workout, shown(name))
        }
        assertEquals("seed $seed, $log", emptyList<WorkInfo>(), jobs())
        signIn("a")
    }

    private companion object {
        const val START = "2026-12-20T10:00:00Z"
        const val EVENTS = 25
        const val SEEDS = 10
    }
}
