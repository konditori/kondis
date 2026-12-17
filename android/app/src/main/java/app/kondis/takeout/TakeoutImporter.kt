package app.kondis.takeout

import android.net.Uri
import android.os.SystemClock
import androidx.core.net.toUri
import app.kondis.data.failureReason
import app.kondis.data.logFailure
import app.kondis.data.remote.KondisApi
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.AppSettings
import app.kondis.data.settings.SettingsRepository
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import retrofit2.HttpException
import java.io.IOException
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

/** A message for the user: the translation [key], its one argument if any, and an untranslated [reason]. */
data class TakeoutNotice(
    val key: String,
    val argument: String? = null,
    val reason: String? = null,
)

/** A `receiving` import that is not being sent right now. */
data class ResumeOption(
    val name: String,
    /** The saved file can still be read, so the upload can go on without picking it again. */
    val fileAvailable: Boolean,
)

data class TakeoutState(
    val loading: Boolean = true,
    /** The largest archive the server takes, when it says. */
    val sizeLimit: Long? = null,
    /** The import on screen, as the server last reported it. */
    val import: TakeoutImport? = null,
    /** Bytes of the archive sent so far, ahead of what the server has confirmed. */
    val sentBytes: Long? = null,
    val uploading: Boolean = false,
    val retrying: Boolean = false,
    val bytesPerSecond: Double? = null,
    val percent: Int = 0,
    val resume: ResumeOption? = null,
    /** Creating or stopping an import. */
    val busy: Boolean = false,
    val notice: TakeoutNotice? = null,
)

/**
 * Uploads a Strava takeout in chunks and follows the import on the server, as docs-takeout-contract.md
 * describes. A singleton, so the upload carries on while the user moves around the app; it stops with the
 * app, and resumes from what the server holds when the screen opens again.
 */
@Singleton
class TakeoutImporter
    @Inject
    constructor(
        private val settingsRepository: SettingsRepository,
        private val apiFactory: KondisApiFactory,
        private val documents: TakeoutDocuments,
        private val store: TakeoutUploadStore,
    ) {
        private val mutableState = MutableStateFlow(TakeoutState())

        // A failure nothing below expected, such as storage that cannot be written, ends that action, not the app.
        private val scope =
            CoroutineScope(
                SupervisorJob() + Dispatchers.IO +
                    CoroutineExceptionHandler { _, error ->
                        logFailure(TAG, "A takeout action failed", error)
                        mutableState.update {
                            it.copy(
                                busy = false,
                                notice = TakeoutNotice("strava_import_failed", reason = error.failureReason()),
                            )
                        }
                    },
            )
        val state: StateFlow<TakeoutState> = mutableState.asStateFlow()

        private val actions = Mutex()
        private var uploadJob: Job? = null

        private val uploadRunning: Boolean get() = uploadJob?.isActive == true

        /** Loads the newest import, if it still runs or just finished, and whether its upload can resume. */
        suspend fun open() {
            if (uploadRunning) return
            actions.withLock {
                mutableState.update { it.copy(loading = it.import == null, notice = null) }
                val settings = settings()
                val api = apiFactory.create(settings)
                val limit =
                    runCatching {
                        api
                            .capabilities()
                            .uploads
                            ?.limits
                            ?.takeoutArchiveBytes
                    }.logFailure(TAG, "Could not read the server's upload limits")
                        .getOrNull()
                val imports =
                    runCatching { api.takeoutImports().imports }
                        .logFailure(TAG, "Could not load takeout imports")
                        .getOrElse { error ->
                            mutableState.update {
                                it.copy(
                                    loading = false,
                                    sizeLimit = limit,
                                    notice = TakeoutNotice("strava_import_failed", reason = error.failureReason()),
                                )
                            }
                            return
                        }
                val shown = importToShow(imports, Instant.now())
                val saved = store.load()
                val savedForShown =
                    saved?.takeIf {
                        shown != null &&
                            it.importId == shown.importId &&
                            it.accountKey == accountKey(settings) &&
                            shown.state == TakeoutStatus.Receiving
                    }
                if (saved != null && savedForShown == null) forget(saved)
                val resume =
                    if (shown?.state == TakeoutStatus.Receiving) {
                        val archive = shown.archive!!
                        ResumeOption(
                            name = archive.name,
                            fileAvailable =
                                savedForShown != null && documents.isReadable(savedForShown.uri.toUri(), archive.size),
                        )
                    } else {
                        null
                    }
                mutableState.update { current ->
                    current.copy(
                        loading = false,
                        sizeLimit = limit,
                        import = shown,
                        sentBytes = null,
                        retrying = false,
                        bytesPerSecond = null,
                        percent = shown?.let { overallPercent(it, previous = current.percentFor(it)) } ?: 0,
                        resume = resume,
                    )
                }
            }
        }

        /** Starts a new import with the document at [uri]. */
        fun start(uri: Uri) {
            scope.launch {
                actions.withLock {
                    if (uploadRunning) return@withLock
                    val document = documents.describe(uri)
                    if (document == null || !document.name.endsWith(".zip", ignoreCase = true)) {
                        mutableState.update { it.copy(notice = TakeoutNotice("strava_choose_zip")) }
                        return@withLock
                    }
                    val limit = mutableState.value.sizeLimit
                    if (limit != null && document.size > limit) {
                        mutableState.update { it.copy(notice = TakeoutNotice("takeout_too_large", formatBytes(limit))) }
                        return@withLock
                    }
                    mutableState.update { it.copy(busy = true, notice = null) }
                    val settings = settings()
                    val created =
                        runCatching {
                            apiFactory
                                .create(settings)
                                .createTakeoutImport(CreateTakeoutImport(document.name, document.size))
                        }.logFailure(TAG, "Could not start the takeout import")
                            .getOrElse { error ->
                                mutableState.update {
                                    it.copy(busy = false, notice = createFailure(error, limit))
                                }
                                return@withLock
                            }
                    documents.keepAccess(uri)
                    val saved =
                        SavedTakeoutUpload(
                            accountKey(settings),
                            created.importId,
                            uri.toString(),
                            document.name,
                            document.size,
                        )
                    store.save(saved)
                    mutableState.update {
                        it.copy(busy = false, import = created, percent = 0, resume = null, sentBytes = 0)
                    }
                    launchUpload(saved, created)
                }
            }
        }

        /** Resumes the shown `receiving` import with the file this device saved for it. */
        fun resume() {
            scope.launch {
                actions.withLock {
                    val import = mutableState.value.import ?: return@withLock
                    val saved = store.load()?.takeIf { it.importId == import.importId } ?: return@withLock
                    resumeWith(saved, import)
                }
            }
        }

        /** Resumes the shown `receiving` import with a file picked again, if it is the same one. */
        fun resume(uri: Uri) {
            scope.launch {
                actions.withLock {
                    val import = mutableState.value.import ?: return@withLock
                    val archive = import.archive ?: return@withLock
                    val document = documents.describe(uri)
                    if (document == null || document.name != archive.name || document.size != archive.size) {
                        mutableState.update { it.copy(notice = TakeoutNotice("takeout_wrong_file", archive.name)) }
                        return@withLock
                    }
                    store.load()?.let { forget(it) }
                    documents.keepAccess(uri)
                    val saved =
                        SavedTakeoutUpload(
                            accountKey(settings()),
                            import.importId,
                            uri.toString(),
                            archive.name,
                            archive.size,
                        )
                    store.save(saved)
                    resumeWith(saved, import)
                }
            }
        }

        /** Stops the shown import at whatever stage it is; activities already imported stay. */
        fun cancel() {
            scope.launch {
                uploadJob?.cancel()
                uploadJob?.join()
                actions.withLock {
                    val import = mutableState.value.import ?: return@withLock
                    mutableState.update { it.copy(busy = true, notice = null) }
                    val api = apiFactory.create(settings())
                    runCatching { api.cancelTakeoutImport(import.importId) }
                        .logFailure(TAG, "Could not stop the takeout import")
                        .onFailure { error ->
                            mutableState.update {
                                it.copy(
                                    busy = false,
                                    notice = TakeoutNotice("strava_import_failed", reason = error.failureReason()),
                                )
                            }
                            return@withLock
                        }
                    store.load()?.let { forget(it) }
                    val after =
                        runCatching { api.takeoutImport(import.importId) }
                            .logFailure(TAG, "Could not load the stopped takeout import")
                            .getOrDefault(import.copy(status = TakeoutStatus.Cancelled.wire))
                    mutableState.update {
                        it.copy(
                            busy = false,
                            import = after,
                            uploading = false,
                            retrying = false,
                            resume = null,
                            sentBytes = null,
                        )
                    }
                }
            }
        }

        /** Fetches the shown import once; returns whether anything changed, or null when it could not. */
        suspend fun poll(): Boolean? {
            if (uploadRunning) return false
            val import = mutableState.value.import ?: return null
            if (import.state.finished || import.state == TakeoutStatus.Receiving) return null
            val latest =
                runCatching { apiFactory.create(settings()).takeoutImport(import.importId) }
                    .logFailure(TAG, "Could not refresh the takeout import")
                    .getOrNull() ?: return null
            if (latest.state.finished) store.load()?.takeIf { it.importId == latest.importId }?.let { forget(it) }
            var changed = false
            mutableState.update { current ->
                if (current.import?.importId != latest.importId) return@update current
                changed = current.import != latest
                current.copy(import = latest, percent = overallPercent(latest, previous = current.percentFor(latest)))
            }
            return changed
        }

        /** Clears a finished import from the screen, to pick another takeout. */
        fun dismiss() {
            if (uploadRunning) return
            mutableState.update {
                TakeoutState(loading = false, sizeLimit = it.sizeLimit)
            }
        }

        fun dismissNotice() {
            mutableState.update { it.copy(notice = null) }
        }

        private fun resumeWith(
            saved: SavedTakeoutUpload,
            import: TakeoutImport,
        ) {
            if (uploadRunning) return
            mutableState.update { it.copy(resume = null, notice = null) }
            launchUpload(saved, import)
        }

        private fun launchUpload(
            saved: SavedTakeoutUpload,
            import: TakeoutImport,
        ) {
            mutableState.update { it.copy(uploading = true, retrying = false, bytesPerSecond = null) }
            uploadJob =
                scope.launch {
                    try {
                        upload(saved, import)
                    } finally {
                        mutableState.update { it.copy(uploading = false, retrying = false) }
                    }
                }
        }

        /** Sends the archive from what the server holds, one chunk at a time, until the server takes over. */
        private suspend fun upload(
            saved: SavedTakeoutUpload,
            initial: TakeoutImport,
        ) {
            val api = apiFactory.createForLargeUploads(settings())
            val uri = saved.uri.toUri()
            val meter = SpeedMeter()
            var current = initial
            var failures = 0
            var blocks = 0
            var lastPublished = 0L
            meter.reset(SystemClock.elapsedRealtime(), current.archive?.received ?: 0)

            while (true) {
                val archive = current.archive ?: return
                if (current.state != TakeoutStatus.Receiving || archive.received >= archive.size) break
                val offset = archive.received
                val length = chunkLength(offset, archive.chunkSize, archive.size)
                val body =
                    documents.chunk(uri, offset, length) { sent ->
                        val now = SystemClock.elapsedRealtime()
                        val speed =
                            synchronized(meter) {
                                meter.add(now, offset + sent)
                                meter.bytesPerSecond()
                            }
                        if (sent == length || now - lastPublished >= PROGRESS_INTERVAL_MILLIS) {
                            lastPublished = now
                            publishProgress(offset + sent, speed)
                        }
                    }
                try {
                    current = api.uploadTakeoutChunk(current.importId, offset, body)
                    failures = 0
                    blocks = 0
                    publish(current, retrying = false)
                } catch (error: ArchiveReadException) {
                    // The file moved, changed or lost its permission: only picking it again helps.
                    logFailure(TAG, "Could not read the takeout file", error)
                    mutableState.update {
                        it.copy(sentBytes = null, resume = ResumeOption(archive.name, fileAvailable = false))
                    }
                    return
                } catch (error: HttpException) {
                    // Peek, so a JSON 403 still has its message for the failure reason below.
                    val firewall =
                        error.code() == 403 &&
                            isFirewallBlock(
                                error.code(),
                                runCatching {
                                    error
                                        .response()
                                        ?.errorBody()
                                        ?.source()
                                        ?.peek()
                                        ?.readUtf8()
                                }.getOrNull(),
                            )
                    when {
                        firewall && ++blocks >= MAX_FIREWALL_BLOCKS -> {
                            val ray = error.response()?.headers()?.get("cf-ray")
                            logFailure(TAG, "A firewall keeps refusing a takeout chunk (Cloudflare Ray ID $ray)", error)
                            mutableState.update {
                                it.copy(
                                    sentBytes = null,
                                    notice =
                                        if (ray != null) {
                                            TakeoutNotice("takeout_blocked_ray", ray)
                                        } else {
                                            TakeoutNotice("takeout_blocked")
                                        },
                                    resume = ResumeOption(archive.name, fileAvailable = true),
                                )
                            }
                            return
                        }

                        firewall -> {
                            failures++
                            current = retryAfter(api, current, failures, error, meter)
                        }

                        error.code() == 409 -> {
                            logFailure(TAG, "The server holds a different offset; catching up", error)
                            current = refetch(api, current) ?: current
                            synchronized(meter) {
                                meter.reset(
                                    SystemClock.elapsedRealtime(),
                                    current.archive?.received ?: 0,
                                )
                            }
                            publish(current, retrying = false)
                        }

                        error.code() >= 500 || error.code() == 429 -> {
                            failures++
                            current = retryAfter(api, current, failures, error, meter)
                        }

                        else -> {
                            logFailure(TAG, "The server refused a takeout chunk", error)
                            val latest = refetch(api, current) ?: current
                            mutableState.update {
                                it.copy(
                                    import = latest,
                                    sentBytes = null,
                                    notice = TakeoutNotice("strava_import_failed", reason = error.failureReason()),
                                    resume =
                                        if (latest.state == TakeoutStatus.Receiving) {
                                            ResumeOption(archive.name, fileAvailable = true)
                                        } else {
                                            null
                                        },
                                )
                            }
                            return
                        }
                    }
                } catch (error: IOException) {
                    failures++
                    current = retryAfter(api, current, failures, error, meter)
                }
            }
            // The server has the whole archive and takes it from here; the file is no longer needed.
            forget(saved)
            mutableState.update { it.copy(sentBytes = null, bytesPerSecond = null) }
        }

        /** Waits before the next try; every few failures asks the server how much it holds. */
        private suspend fun retryAfter(
            api: KondisApi,
            current: TakeoutImport,
            failures: Int,
            error: Throwable,
            meter: SpeedMeter,
        ): TakeoutImport {
            logFailure(TAG, "Could not send a takeout chunk (attempt $failures)", error)
            val received = current.archive?.received ?: 0
            mutableState.update { it.copy(retrying = true, sentBytes = received, bytesPerSecond = null) }
            delay(retryDelayMillis(failures))
            val latest = if (failures % REFETCH_EVERY == 0) refetch(api, current) ?: current else current
            synchronized(meter) { meter.reset(SystemClock.elapsedRealtime(), latest.archive?.received ?: received) }
            return latest
        }

        private suspend fun refetch(
            api: KondisApi,
            current: TakeoutImport,
        ): TakeoutImport? =
            runCatching { api.takeoutImport(current.importId) }
                .logFailure(TAG, "Could not refresh the takeout import")
                .getOrNull()

        private fun publish(
            import: TakeoutImport,
            retrying: Boolean,
        ) {
            mutableState.update { current ->
                current.copy(
                    import = import,
                    retrying = retrying,
                    sentBytes = maxOf(current.sentBytes ?: 0, import.archive?.received ?: 0),
                    percent = overallPercent(import, current.sentBytes, current.percentFor(import)),
                )
            }
        }

        private fun publishProgress(
            sentBytes: Long,
            bytesPerSecond: Double?,
        ) {
            mutableState.update { current ->
                val import = current.import ?: return@update current
                current.copy(
                    sentBytes = sentBytes,
                    bytesPerSecond = bytesPerSecond ?: current.bytesPerSecond,
                    retrying = false,
                    percent = overallPercent(import, sentBytes, current.percentFor(import)),
                )
            }
        }

        /** Drops the saved upload and the permission to read its file. */
        private suspend fun forget(saved: SavedTakeoutUpload) {
            documents.releaseAccess(saved.uri.toUri())
            store.clear()
        }

        private fun createFailure(
            error: Throwable,
            limit: Long?,
        ): TakeoutNotice =
            if (error is HttpException && error.code() == 413) {
                limit?.let { TakeoutNotice("takeout_too_large", formatBytes(it)) }
                    ?: TakeoutNotice("strava_import_failed", reason = error.failureReason())
            } else {
                TakeoutNotice("strava_import_failed", reason = error.failureReason())
            }

        private suspend fun settings(): AppSettings = settingsRepository.settings.first()

        private fun accountKey(settings: AppSettings): String = settings.accountKey ?: settings.serverUrl

        private companion object {
            const val PROGRESS_INTERVAL_MILLIS = 250L
            const val REFETCH_EVERY = 3
        }
    }

/** The percent shown for [import] so far, so a new import starts again from zero. */
private fun TakeoutState.percentFor(import: TakeoutImport): Int =
    if (this.import?.importId ==
        import.importId
    ) {
        percent
    } else {
        0
    }

private const val TAG = "KondisTakeout"
