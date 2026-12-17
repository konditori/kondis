package app.kondis.takeout

import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Instant
import java.util.Locale

class TakeoutProgressTest {
    private lateinit var originalLocale: Locale

    @Before
    fun setUp() {
        originalLocale = Locale.getDefault()
        Locale.setDefault(Locale.US)
    }

    @After
    fun tearDown() {
        Locale.setDefault(originalLocale)
    }

    private fun import(
        status: TakeoutStatus,
        received: Long = 0,
        size: Long = 1_000,
        total: Int? = null,
        uploaded: Int = 0,
        processed: Int = 0,
        updatedAt: String = "2026-12-17T10:03:00Z",
    ) = TakeoutImport(
        importId = "import-1",
        status = status.wire,
        archive = TakeoutArchive("export_1.zip", size, received, chunkSize = 100),
        total = total,
        uploaded = uploaded,
        processed = processed,
        createdAt = "2026-12-17T10:00:00Z",
        updatedAt = updatedAt,
    )

    @Test
    fun `overall percent follows each step's share`() {
        assertEquals(0, overallPercent(import(TakeoutStatus.Receiving, received = 0)))
        assertEquals(20, overallPercent(import(TakeoutStatus.Receiving, received = 500)))
        assertEquals(40, overallPercent(import(TakeoutStatus.Scanning, received = 1_000)))
        assertEquals(45, overallPercent(import(TakeoutStatus.Uploading, received = 1_000, total = 100)))
        assertEquals(58, overallPercent(import(TakeoutStatus.Uploading, received = 1_000, total = 100, uploaded = 50)))
        assertEquals(
            85,
            overallPercent(import(TakeoutStatus.Processing, received = 1_000, total = 100, processed = 50)),
        )
        assertEquals(
            100,
            overallPercent(import(TakeoutStatus.Completed, received = 1_000, total = 100, processed = 100)),
        )
    }

    @Test
    fun `overall percent counts bytes sent before the server confirms them`() {
        assertEquals(30, overallPercent(import(TakeoutStatus.Receiving, received = 500), sentBytes = 750))
        // The server's own figure wins when it is ahead.
        assertEquals(30, overallPercent(import(TakeoutStatus.Receiving, received = 750), sentBytes = 100))
    }

    @Test
    fun `overall percent never moves backwards`() {
        assertEquals(40, overallPercent(import(TakeoutStatus.Receiving, received = 500), previous = 40))
        // Processing starts at 70 even when unpacking reached only 60.
        assertEquals(70, overallPercent(import(TakeoutStatus.Processing, total = 10), previous = 60))
    }

    @Test
    fun `an archive without activities counts as unpacked`() {
        assertEquals(70, overallPercent(import(TakeoutStatus.Uploading, received = 1_000, total = 0)))
    }

    @Test
    fun `steps before the current one are done and later ones pending`() {
        val receiving = stepViews(import(TakeoutStatus.Receiving, received = 250), sentBytes = 340)
        assertEquals(
            listOf(StepState.Active, StepState.Pending, StepState.Pending, StepState.Pending),
            receiving.map { it.state },
        )
        assertEquals(0.34f, receiving[0].fraction!!, 0.0001f)

        val scanning = stepViews(import(TakeoutStatus.Scanning, received = 1_000))
        assertEquals(
            listOf(StepState.Done, StepState.Active, StepState.Pending, StepState.Pending),
            scanning.map { it.state },
        )
        assertNull("checking the archive cannot be measured", scanning[1].fraction)

        val processing =
            stepViews(import(TakeoutStatus.Processing, received = 1_000, total = 4, uploaded = 4, processed = 1))
        assertEquals(
            listOf(StepState.Done, StepState.Done, StepState.Done, StepState.Active),
            processing.map { it.state },
        )
        assertEquals(0.25f, processing[3].fraction!!, 0.0001f)

        val completed =
            stepViews(import(TakeoutStatus.Completed, received = 1_000, total = 4, uploaded = 4, processed = 4))
        assertTrue(completed.all { it.state == StepState.Done && it.fraction == 1f })
    }

    @Test
    fun `unpacking and importing run together`() {
        val views =
            stepViews(import(TakeoutStatus.Uploading, received = 1_000, total = 10, uploaded = 6, processed = 2))
        assertEquals(listOf(StepState.Done, StepState.Done, StepState.Active, StepState.Active), views.map { it.state })
        assertEquals(0.6f, views[2].fraction!!, 0.0001f)
        assertEquals(0.2f, views[3].fraction!!, 0.0001f)
        assertEquals(3, stepNumber(import(TakeoutStatus.Uploading)))
    }

    @Test
    fun `a failed import shows the steps it got through`() {
        val failed = import(TakeoutStatus.Failed, received = 1_000, total = null)
        assertEquals(
            listOf(
                StepState.Done,
                StepState.Pending,
                StepState.Pending,
                StepState.Pending,
            ),
            stepViews(failed).map {
                it.state
            },
        )
        assertEquals(2, stepNumber(failed))
    }

    @Test
    fun `chunks are full until the last one`() {
        assertEquals(16L, chunkLength(offset = 0, chunkSize = 16, size = 40))
        assertEquals(16L, chunkLength(offset = 16, chunkSize = 16, size = 40))
        assertEquals(8L, chunkLength(offset = 32, chunkSize = 16, size = 40))
        assertEquals(0L, chunkLength(offset = 40, chunkSize = 16, size = 40))
    }

    @Test(expected = IllegalArgumentException::class)
    fun `an offset past the archive is refused`() {
        chunkLength(offset = 41, chunkSize = 16, size = 40)
    }

    @Test
    fun `retries back off up to thirty seconds`() {
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 30_000L, 30_000L), (1..7).map(::retryDelayMillis))
    }

    @Test
    fun `only an HTML 403 counts as a firewall block`() {
        assertTrue(isFirewallBlock(403, "\n<!DOCTYPE html><title>Attention Required! | Cloudflare</title>"))
        assertFalse(isFirewallBlock(403, """{"message":"Forbidden"}"""))
        assertFalse(isFirewallBlock(403, null))
        assertFalse(isFirewallBlock(502, "<html>Bad gateway</html>"))
    }

    @Test
    fun `the screen shows running imports and ones that finished within the hour`() {
        val now = Instant.parse("2026-12-17T11:00:00Z")
        assertTrue(shouldShowOnOpen(import(TakeoutStatus.Processing, updatedAt = "2026-12-16T10:00:00Z"), now))
        assertTrue(shouldShowOnOpen(import(TakeoutStatus.Completed, updatedAt = "2026-12-17T10:30:00Z"), now))
        assertFalse(shouldShowOnOpen(import(TakeoutStatus.Completed, updatedAt = "2026-12-17T09:30:00Z"), now))
        assertFalse(shouldShowOnOpen(import(TakeoutStatus.Processing).copy(archive = null), now))

        val older = import(TakeoutStatus.Receiving).copy(importId = "older")
        assertEquals(null, importToShow(emptyList(), now))
        assertEquals("import-1", importToShow(listOf(import(TakeoutStatus.Scanning), older), now)?.importId)
        assertNull(importToShow(listOf(import(TakeoutStatus.Failed, updatedAt = "2026-12-17T08:00:00Z"), older), now))
    }

    @Test
    fun `elapsed time stops when the import finishes`() {
        val now = Instant.parse("2026-12-17T10:05:00Z")
        assertEquals(300L, elapsedSeconds(import(TakeoutStatus.Processing), now))
        assertEquals(180L, elapsedSeconds(import(TakeoutStatus.Completed), now))
    }

    @Test
    fun `speed is measured over a sliding window`() {
        val meter = SpeedMeter(windowMillis = 10_000)
        meter.reset(0, 0)
        assertNull("too soon to tell", meter.bytesPerSecond())
        meter.add(500, 500_000)
        assertNull("under a second is too soon to tell", meter.bytesPerSecond())
        meter.add(2_000, 4_000_000)
        assertEquals(2_000_000.0, meter.bytesPerSecond()!!, 0.1)
        // A slower stretch takes over once the fast one leaves the window.
        meter.add(12_000, 5_000_000)
        meter.add(22_000, 6_000_000)
        assertEquals(100_000.0, meter.bytesPerSecond()!!, 0.1)
        meter.reset(30_000, 100)
        assertNull(meter.bytesPerSecond())
    }

    @Test
    fun `time left comes from the speed`() {
        assertEquals(6L, secondsLeft(remaining = 102_000_000, bytesPerSecond = 17_000_000.0))
        assertEquals(1L, secondsLeft(remaining = 1, bytesPerSecond = 17_000_000.0))
        assertEquals(0L, secondsLeft(remaining = 0, bytesPerSecond = null))
        assertNull(secondsLeft(remaining = 10, bytesPerSecond = null))
    }

    @Test
    fun `sizes read in decimal units`() {
        assertEquals("0 B", formatBytes(0))
        assertEquals("999 B", formatBytes(999))
        assertEquals("1.0 KB", formatBytes(1_000))
        assertEquals("54 MB", formatBytes(54_000_000))
        assertEquals("159 MB", formatBytes(159_400_000))
        assertEquals("1.0 MB", formatBytes(999_600))
        assertEquals("2.5 GB", formatBytes(2_500_000_000))
        assertEquals("17 MB/s", formatByteRate(17_200_000.0))
        assertEquals("—", formatByteRate(null))
    }

    @Test
    fun `imports decode from the contract's JSON`() {
        val json = Json { ignoreUnknownKeys = true }
        val decoded =
            json.decodeFromString<TakeoutImport>(
                """
                {"importId":"uuid","status":"processing",
                 "archive":{"name":"export_123.zip","size":734003200,"received":734003200,"chunkSize":16777216},
                 "total":812,"uploaded":400,"processed":350,"failed":2,"duplicates":40,"error":null,
                 "failures":[{"itemKey":"activity:activities/123.fit.gz","name":"Morning run","error":"bad file"}],
                 "createdAt":"2026-12-17T10:00:00.000Z","updatedAt":"2026-12-17T10:03:00.000Z","futureField":1}
                """.trimIndent(),
            )
        assertEquals(TakeoutStatus.Processing, decoded.state)
        assertEquals(16_777_216L, decoded.archive?.chunkSize)
        assertEquals(308, decoded.imported)
        assertEquals("Morning run", decoded.failures.single().name)
        assertEquals(TakeoutStatus.Processing, TakeoutStatus.from("some_new_state"))
    }
}
