package app.kondis.strength

import org.junit.Assert.assertEquals
import org.junit.Test

class StrengthUnitsTest {
    private fun workout(vararg blocks: StrengthBlock) =
        StrengthWorkout("w", "Workout", "active", "2026-12-15T10:00:00Z", blocks = blocks.toList())

    @Test
    fun anEmptyWorkoutStartsInTheLiftersOwnUnits() {
        assertEquals("kg", workoutUnit(workout(), "kg"))
        assertEquals("lb", workoutUnit(workout(), "lb"))
    }

    @Test
    fun newSetsFollowTheLastWeightedSetByPosition() {
        val later =
            StrengthBlock(
                "later",
                "bench",
                2.0,
                sets =
                    listOf(
                        StrengthSet("b2", 2.0, weightKg = 60.0, enteredUnit = "lb"),
                        StrengthSet("b1", 1.0, weightKg = 60.0, enteredUnit = "kg"),
                    ),
            )
        val earlier =
            StrengthBlock("earlier", "squat", 1.0, sets = listOf(StrengthSet("s1", 1.0, weightKg = 100.0)))
        assertEquals("lb", workoutUnit(workout(later, earlier), "kg"))
    }

    @Test
    fun setsWithoutAWeightDoNotSetTheUnit() {
        val block =
            StrengthBlock(
                "b",
                "squat",
                1.0,
                sets =
                    listOf(
                        StrengthSet("a", 1.0, weightKg = 100.0, enteredUnit = "lb"),
                        StrengthSet("b", 2.0, enteredUnit = "kg"),
                    ),
            )
        assertEquals("lb", workoutUnit(workout(block), "kg"))
    }

    @Test
    fun aKiloBarIsTheNearestFivePoundBar() {
        assertEquals(45.0, barInLb(20.0), 0.0)
        assertEquals(35.0, barInLb(15.0), 0.0)
        assertEquals(20.0, barInLb(10.0), 0.0)
    }

    @Test
    fun poundsLoadWithPoundPlatesOnAPoundBar() {
        val kit = plateKit("lb", null, StrengthPreferences())
        assertEquals(45.0, kit.bar, 0.0)

        // The US gym has no limit on any plate, so 90 lb a side is a 55 and a 35, as StrengthLog loads it.
        val load = kit.load(225 * KG_PER_LB)
        assertEquals(listOf(PlateStock(55.0, 1), PlateStock(35.0, 1)), load.perSide)
        assertEquals(225.0, load.totalKg, 1e-9)
        assertEquals(0.0, load.shortKg, 1e-9)

        val odd = kit.load(187.5 * KG_PER_LB)
        assertEquals(listOf(PlateStock(55.0, 1), PlateStock(10.0, 1), PlateStock(5.0, 1)), odd.perSide)
        assertEquals(185.0, odd.totalKg, 1e-9)
        assertEquals(2.5, odd.shortKg, 1e-9)
    }

    @Test
    fun poundPlatesAreDrawnAtTheirKiloSize() {
        val kit = plateKit("lb", null, StrengthPreferences())
        val drawn = kit.drawn(kit.load(135 * KG_PER_LB))
        assertEquals(45 * KG_PER_LB, drawn.perSide.single().weightKg, 1e-9)
    }

    @Test
    fun weightsPrintInTheUnitTheyWereLiftedIn() {
        assertEquals("100 kg", weightIn(100.0, "kg"))
        assertEquals("225 lb", weightIn(225 * KG_PER_LB, "lb"))
        assertEquals(null, sharedUnit(listOf("kg", "lb")))
        assertEquals("lb", sharedUnit(listOf("lb", "lb")))
    }
}
