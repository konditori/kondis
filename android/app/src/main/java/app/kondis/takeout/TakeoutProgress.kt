package app.kondis.takeout

import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlin.math.roundToInt

/**
 * The four steps every client shows for a takeout import, with the share of the overall percent each one
 * covers: upload 0–40, check 40–45, unpack 45–70, import 70–100.
 */
enum class TakeoutStep(
    val labelKey: String,
    val start: Int,
    val end: Int,
) {
    Upload("takeout_step_upload", 0, 40),
    Check("takeout_step_check", 40, 45),
    Unpack("takeout_step_unpack", 45, 70),
    Import("takeout_step_import", 70, 100),
    ;

    val weight: Int get() = end - start
}

enum class StepState { Done, Active, Pending }

/** One row of the step list. [fraction] is the step's own progress, or null when it cannot be measured. */
data class StepView(
    val step: TakeoutStep,
    val state: StepState,
    val fraction: Float?,
)

private fun ratio(
    part: Long,
    whole: Long?,
): Float =
    when {
        whole == null -> 0f
        whole <= 0L -> 1f
        else -> (part.toFloat() / whole).coerceIn(0f, 1f)
    }

/** Bytes the server holds, or [sentBytes] when the app knows more while a chunk is on its way. */
private fun TakeoutImport.bytesSent(sentBytes: Long?): Long = maxOf(archive?.received ?: 0L, sentBytes ?: 0L)

private fun TakeoutImport.uploadFraction(sentBytes: Long?): Float =
    archive?.let { ratio(bytesSent(sentBytes), it.size) } ?: 1f

private fun TakeoutImport.unpackFraction(): Float = ratio(uploaded.toLong(), total?.toLong())

private fun TakeoutImport.importFraction(): Float = ratio(processed.toLong(), total?.toLong())

/**
 * The last step a failed or stopped import reached, judged from what it had done: the upload while bytes were
 * missing, the check until activities were counted, then unpacking until every activity was queued.
 */
private fun TakeoutImport.reachedStep(): TakeoutStep {
    val archive = archive
    return when {
        archive != null && archive.received < archive.size -> TakeoutStep.Upload
        total == null -> TakeoutStep.Check
        uploaded < total -> TakeoutStep.Unpack
        else -> TakeoutStep.Import
    }
}

/**
 * The overall percent shown large. It never moves backwards: pass the figure shown last as [previous].
 * [sentBytes] is what the app has sent of the archive, known before the server answers.
 */
fun overallPercent(
    import: TakeoutImport,
    sentBytes: Long? = null,
    previous: Int = 0,
): Int {
    fun within(
        step: TakeoutStep,
        fraction: Float,
    ) = step.start + (step.weight * fraction).roundToInt()

    val figure =
        when (import.state) {
            TakeoutStatus.Receiving -> within(TakeoutStep.Upload, import.uploadFraction(sentBytes))
            TakeoutStatus.Scanning -> TakeoutStep.Check.start
            TakeoutStatus.Uploading -> within(TakeoutStep.Unpack, import.unpackFraction())
            TakeoutStatus.Processing -> within(TakeoutStep.Import, import.importFraction())
            TakeoutStatus.Completed -> 100
            TakeoutStatus.Failed, TakeoutStatus.Cancelled -> 0
        }
    return maxOf(figure, previous).coerceIn(0, 100)
}

/** The step list: steps before the current one are done, the current one is active, the rest pending. */
fun stepViews(
    import: TakeoutImport,
    sentBytes: Long? = null,
): List<StepView> {
    val status = import.state
    // Activities finish importing while others are still unpacked, so both steps are active then.
    val active: Set<TakeoutStep> =
        when (status) {
            TakeoutStatus.Receiving -> setOf(TakeoutStep.Upload)
            TakeoutStatus.Scanning -> setOf(TakeoutStep.Check)
            TakeoutStatus.Uploading -> setOf(TakeoutStep.Unpack, TakeoutStep.Import)
            TakeoutStatus.Processing -> setOf(TakeoutStep.Import)
            else -> emptySet()
        }
    val firstOpen: TakeoutStep? =
        when (status) {
            TakeoutStatus.Completed -> null
            TakeoutStatus.Failed, TakeoutStatus.Cancelled -> import.reachedStep()
            else -> active.minBy { it.ordinal }
        }
    return TakeoutStep.entries.map { step ->
        val state =
            when {
                step in active -> StepState.Active
                firstOpen == null || step.ordinal < firstOpen.ordinal -> StepState.Done
                else -> StepState.Pending
            }
        val fraction =
            when (step) {
                TakeoutStep.Upload -> import.uploadFraction(sentBytes)
                TakeoutStep.Check -> null
                TakeoutStep.Unpack -> import.unpackFraction()
                TakeoutStep.Import -> import.importFraction()
            }
        StepView(
            step = step,
            state = state,
            fraction =
                when (state) {
                    StepState.Done -> 1f
                    StepState.Pending -> 0f
                    StepState.Active -> fraction
                },
        )
    }
}

/** The "Step n of 4" figure: the first step still running, or 4 once the import is over. */
fun stepNumber(import: TakeoutImport): Int =
    when (import.state) {
        TakeoutStatus.Receiving -> 1
        TakeoutStatus.Scanning -> 2
        TakeoutStatus.Uploading -> 3
        TakeoutStatus.Processing, TakeoutStatus.Completed -> 4
        TakeoutStatus.Failed, TakeoutStatus.Cancelled -> import.reachedStep().ordinal + 1
    }

/** How many bytes the chunk at [offset] holds: a full [chunkSize], or what is left of the archive. */
fun chunkLength(
    offset: Long,
    chunkSize: Long,
    size: Long,
): Long {
    require(chunkSize > 0) { "chunkSize must be positive" }
    require(offset in 0..size) { "offset $offset is outside the archive of $size bytes" }
    return minOf(chunkSize, size - offset)
}

/** The wait before retry [attempt] (1 for the first retry): 1 s, 2 s, 4 s … up to 30 s. */
fun retryDelayMillis(attempt: Int): Long {
    val exponent = (attempt - 1).coerceIn(0, 5)
    return minOf(1_000L shl exponent, 30_000L)
}

/** Firewall refusals of one chunk after which the upload gives up: the same bytes keep matching a rule. */
const val MAX_FIREWALL_BLOCKS = 3

/**
 * Whether a refused chunk came from a firewall in front of the server (Cloudflare's WAF) rather than from
 * Kondis: a 403 with an HTML page instead of the server's JSON. Compressed bytes can match an attack
 * signature by chance, so the chunk is tried again a few times before the upload stops.
 */
fun isFirewallBlock(
    status: Int,
    body: String?,
): Boolean = status == 403 && body?.trimStart()?.startsWith("<") == true

private fun parseInstant(value: String): Instant? = runCatching { Instant.parse(value) }.getOrNull()

/**
 * Whether the screen shows [import] when it opens: while it still runs, or for an hour after it finished.
 * Imports from before chunked uploads have no archive and are left out.
 */
fun shouldShowOnOpen(
    import: TakeoutImport,
    now: Instant,
): Boolean {
    if (import.archive == null) return false
    if (!import.state.finished) return true
    val finishedAt = parseInstant(import.updatedAt) ?: return false
    return Duration.between(finishedAt, now) <= Duration.ofHours(1)
}

/** The newest import, if the screen should show it; see [shouldShowOnOpen]. */
fun importToShow(
    imports: List<TakeoutImport>,
    now: Instant,
): TakeoutImport? = imports.firstOrNull()?.takeIf { shouldShowOnOpen(it, now) }

/** Seconds the import has run: until now while it runs, until its last update once finished. */
fun elapsedSeconds(
    import: TakeoutImport,
    now: Instant,
): Long? {
    val start = parseInstant(import.createdAt) ?: return null
    val end = if (import.state.finished) parseInstant(import.updatedAt) ?: now else now
    return Duration.between(start, end).seconds.coerceAtLeast(0)
}

/**
 * Upload speed over a sliding window, so a slow chunk shows soon without one fast chunk making the figure
 * jump about. Times are in milliseconds from any fixed origin.
 */
class SpeedMeter(
    private val windowMillis: Long = 10_000,
) {
    private val samples = ArrayDeque<Pair<Long, Long>>()

    /** Forgets earlier samples, as after a resume where the bytes jump to what the server holds. */
    fun reset(
        timeMillis: Long,
        bytes: Long,
    ) {
        samples.clear()
        samples.addLast(timeMillis to bytes)
    }

    fun add(
        timeMillis: Long,
        bytes: Long,
    ) {
        if (samples.isEmpty()) {
            samples.addLast(timeMillis to bytes)
            return
        }
        samples.addLast(timeMillis to bytes)
        // Keep one sample older than the window, so the span covers the whole window.
        while (samples.size > 2 && timeMillis - samples[1].first >= windowMillis) samples.removeFirst()
    }

    /** Bytes per second, or null until at least a second of sending has been measured. */
    fun bytesPerSecond(): Double? {
        if (samples.size < 2) return null
        val (firstTime, firstBytes) = samples.first()
        val (lastTime, lastBytes) = samples.last()
        val span = lastTime - firstTime
        if (span < 1_000) return null
        return (lastBytes - firstBytes).coerceAtLeast(0) * 1_000.0 / span
    }
}

/** Seconds until [remaining] bytes are sent at [bytesPerSecond], or null when the speed is unknown. */
fun secondsLeft(
    remaining: Long,
    bytesPerSecond: Double?,
): Long? {
    if (remaining <= 0) return 0
    if (bytesPerSecond == null || bytesPerSecond <= 0.0) return null
    return kotlin.math.ceil(remaining / bytesPerSecond).toLong()
}

private val byteUnits = listOf("B", "KB", "MB", "GB", "TB")

/** A size in decimal units, such as "54 MB" or "1.2 GB": one decimal below ten, none above. */
fun formatBytes(bytes: Long): String {
    var value = bytes.coerceAtLeast(0).toDouble()
    var unit = 0
    // 999.6 KB would round to "1000 KB": move up a unit before that happens.
    while (value >= 999.5 && unit < byteUnits.lastIndex) {
        value /= 1_000
        unit++
    }
    val number =
        when {
            unit == 0 -> value.roundToInt().toString()
            value < 9.95 -> String.format(Locale.getDefault(), "%.1f", value)
            else -> value.roundToInt().toString()
        }
    return "$number ${byteUnits[unit]}"
}

/** A transfer rate such as "17 MB/s", or "—" while it is unknown. */
fun formatByteRate(bytesPerSecond: Double?): String =
    if (bytesPerSecond == null) "—" else "${formatBytes(bytesPerSecond.roundToInt().toLong())}/s"
