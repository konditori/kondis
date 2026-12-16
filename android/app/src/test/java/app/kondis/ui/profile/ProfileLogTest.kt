package app.kondis.ui.profile

import app.kondis.model.Activity
import app.kondis.model.ActivityMonthTotal
import app.kondis.model.ActivityTotals
import app.kondis.model.MonthTotals
import app.kondis.model.byMonth
import app.kondis.model.groupByLocalMonth
import app.kondis.model.localStart
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDateTime
import java.time.YearMonth
import java.time.ZoneId
import java.util.Locale

class ProfileLogTest {
    private val stockholm = ZoneId.of("Europe/Stockholm")

    @Test
    fun `an activity's month is the month of its own local start`() {
        // 22:30 on 31 March in New York is already 1 April in UTC and in Stockholm.
        val run = activity("a", "2026-04-01T02:30:00Z", offsetMinutes = -240)

        assertEquals(LocalDateTime.of(2026, 3, 31, 22, 30), run.localStart(stockholm))
        assertEquals(listOf(YearMonth.of(2026, 3)), groupByLocalMonth(listOf(run), stockholm).map { it.month })
    }

    @Test
    fun `an activity saved without an offset falls back to the device time zone`() {
        val ride = activity("a", "2026-03-31T22:30:00Z", offsetMinutes = null)

        assertEquals(YearMonth.of(2026, 4), groupByLocalMonth(listOf(ride), stockholm).single().month)
        assertEquals(YearMonth.of(2026, 3), groupByLocalMonth(listOf(ride), ZoneId.of("UTC")).single().month)
    }

    @Test
    fun `months keep the newest first order and each keeps its activities in order`() {
        val activities =
            listOf(
                activity("dec-2", "2026-12-14T07:00:00Z"),
                activity("dec-1", "2026-12-01T07:00:00Z"),
                activity("nov-1", "2026-11-30T07:00:00Z"),
                activity("oct-1", "2026-10-02T07:00:00Z"),
            )

        val months = groupByLocalMonth(activities, stockholm)

        assertEquals(
            listOf(YearMonth.of(2026, 12), YearMonth.of(2026, 11), YearMonth.of(2026, 10)),
            months.map { it.month },
        )
        assertEquals(listOf("dec-2", "dec-1"), months[0].activities.map { it.id })
    }

    @Test
    fun `an unreadable start is left out rather than breaking the log`() {
        val months = groupByLocalMonth(listOf(activity("bad", "yesterday"), activity("ok", "2026-12-01T07:00:00Z")))

        assertEquals(listOf("ok"), months.flatMap { month -> month.activities.map { it.id } })
    }

    @Test
    fun `totals add up every sport of a month`() {
        val totals =
            ActivityTotals(
                listOf(
                    ActivityMonthTotal("2026-12", "run", 3, 21_000.0, 6_300, 0.0),
                    ActivityMonthTotal("2026-12", "weight_training", 2, 0.0, 7_200, 8_400.0),
                    ActivityMonthTotal("2026-11", "ride", 1, 40_000.0, 5_400, 0.0),
                ),
            ).byMonth()

        assertEquals(MonthTotals(5, 21_000.0, 13_500, 8_400.0), totals[YearMonth.of(2026, 12)])
        assertEquals(MonthTotals(1, 40_000.0, 5_400, 0.0), totals[YearMonth.of(2026, 11)])
    }

    @Test
    fun `month totals read as hours and minutes`() {
        assertEquals("9 h 40 min", formatHoursMinutes(9 * 3_600L + 40 * 60))
        assertEquals("35 min", formatHoursMinutes(35 * 60L + 10))
        assertEquals("0 min", formatHoursMinutes(0))
    }

    @Test
    fun `volume is whole kilos or pounds with grouping`() {
        assertEquals("8,438 kg", formatVolume(8_437.5, "kg", Locale.US))
        assertEquals("1,000 lb", formatVolume(453.59237, "lb", Locale.US))
    }

    @Test
    fun `a month header names the month and year`() {
        assertEquals("December 2026", formatMonth(YearMonth.of(2026, 12), Locale.US))
        assertEquals("December 2026", formatMonth(YearMonth.of(2026, 12), Locale.forLanguageTag("sv")))
    }

    private fun activity(
        id: String,
        startedAt: String,
        offsetMinutes: Int? = 60,
    ) = Activity(
        id = id,
        sport = "run",
        name = null,
        description = null,
        excludeFromRankings = false,
        startedAt = startedAt,
        timezoneOffsetMinutes = offsetMinutes,
        metrics = null,
        createdAt = startedAt,
        updatedAt = startedAt,
    )
}
