package app.kondis.ui.detail

import app.kondis.model.Activity
import app.kondis.model.ActivityMetrics
import app.kondis.model.MatchedRouteHistory
import app.kondis.model.UnitSystem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneOffset

class MatchedRouteEffortsTest {
    private fun run(
        id: String,
        startedAt: String,
        speed: Double?,
        sport: String = "run",
    ) = Activity(
        id = id,
        sport = sport,
        name = null,
        description = null,
        excludeFromRankings = false,
        startedAt = startedAt,
        timezoneOffsetMinutes = null,
        metrics =
            ActivityMetrics(
                elapsedTime = 1_500.0,
                movingTime = 1_450.0,
                distance = 5_000.0,
                elevationGain = null,
                elevationLoss = null,
                avgSpeed = speed,
                maxSpeed = null,
                avgHr = null,
                maxHr = null,
                avgCadence = null,
                maxCadence = null,
                avgPower = null,
                maxPower = null,
                normalizedPower = null,
                calories = null,
            ),
        createdAt = startedAt,
        updatedAt = startedAt,
    )

    private fun efforts(
        source: String,
        vararg activities: Activity,
    ) = MatchedRouteEfforts.of(MatchedRouteHistory(source, activities.toList()), ZoneOffset.UTC)

    @Test
    fun `ranks every effort by speed, overall and within its year`() {
        val route =
            efforts(
                "b",
                run("a", "2024-05-01T08:00:00Z", 3.0),
                run("b", "2025-05-01T08:00:00Z", 3.4),
                run("c", "2025-06-01T08:00:00Z", 3.2),
                run("d", "2024-06-01T08:00:00Z", 3.3),
            )

        assertEquals(listOf("a", "d", "b", "c"), route.efforts.map { it.activity.id })
        assertEquals(listOf(4, 2, 1, 3), route.efforts.map { it.overallRank })
        assertEquals(listOf(2, 1, 1, 2), route.efforts.map { it.yearRank })
        assertEquals(listOf("b", "d", "c"), route.podium.map { it.activity.id })
        // A run averages its paces: the speed of the mean pace, not the mean speed.
        assertEquals(4 / (1 / 3.0 + 1 / 3.4 + 1 / 3.2 + 1 / 3.3), route.averageSpeed!!, 1e-9)
        assertEquals("b", route.sourceActivityId)
        assertFalse(route.cycling)
    }

    @Test
    fun `an activity without a speed is listed but neither ranked nor charted`() {
        val route =
            efforts(
                "a",
                run("a", "2025-05-01T08:00:00Z", null),
                run("b", "2025-06-01T08:00:00Z", 3.0),
            )

        assertEquals(2, route.efforts.size)
        assertEquals(0, route.efforts.first().overallRank)
        assertEquals(listOf("b"), route.charted.map { it.activity.id })
        assertEquals(1, route.efforts.last().yearRank)
    }

    @Test
    fun `a tie goes to the earlier effort`() {
        val route = efforts("a", run("a", "2025-05-01T08:00:00Z", 3.0), run("b", "2025-06-01T08:00:00Z", 3.0))

        assertEquals(listOf(1, 2), route.efforts.map { it.overallRank })
    }

    @Test
    fun `the source sport decides between pace and speed`() {
        assertTrue(efforts("a", run("a", "2025-05-01T08:00:00Z", 8.0, sport = "ride")).cycling)
        assertTrue(efforts("a", run("a", "2025-05-01T08:00:00Z", 8.0, sport = "mountain_bike")).cycling)
    }

    @Test
    fun `a ride averages its speeds`() {
        val route =
            efforts(
                "a",
                run("a", "2025-05-01T08:00:00Z", 8.0, sport = "ride"),
                run("b", "2025-06-01T08:00:00Z", 10.0, sport = "ride"),
            )

        assertEquals(9.0, route.averageSpeed!!, 1e-9)
    }

    @Test
    fun `an activity that came twice counts once`() {
        val fast = run("b", "2025-06-01T08:00:00Z", 3.5)
        val route = efforts("a", run("a", "2025-05-01T08:00:00Z", 3.0), fast, fast)

        assertEquals(listOf("a", "b"), route.efforts.map { it.activity.id })
        assertEquals(listOf(2, 1), route.efforts.map { it.overallRank })
    }

    @Test
    fun `no history gives no efforts`() {
        val route = MatchedRouteEfforts.of(null)

        assertTrue(route.efforts.isEmpty())
        assertNull(route.averageSpeed)
        assertNull(route.sourceActivityId)
    }

    @Test
    fun `chart values are in the units shown and convert back`() {
        assertEquals(300.0, routeChartValue(1_000.0 / 300, cycling = false, UnitSystem.Metric), 1e-9)
        assertEquals(480.0, routeChartValue(1_609.344 / 480, cycling = false, UnitSystem.Imperial), 1e-9)
        assertEquals(36.0, routeChartValue(10.0, cycling = true, UnitSystem.Metric), 1e-9)
        assertEquals(22.36936, routeChartValue(10.0, cycling = true, UnitSystem.Imperial), 1e-9)
        for (cycling in listOf(false, true)) {
            for (units in UnitSystem.entries) {
                val value = routeChartValue(3.7, cycling, units)
                assertEquals(3.7, routeSpeed(value, cycling, units), 1e-9)
            }
        }
        assertEquals(0.0, routeSpeed(0.0, cycling = false, UnitSystem.Metric), 0.0)
    }
}
