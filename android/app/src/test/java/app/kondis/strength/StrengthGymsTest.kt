package app.kondis.strength

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StrengthGymsTest {
    private val kilos = newGym("kg", "Home", id = "home").copy(active = true)
    private val travel = newGym("lb", "Hotel", id = "hotel").copy(active = true)
    private val other = newGym("lb", "Box", id = "box")

    @Test
    fun aWorkoutCachedBeforeGymsGetsTheGymsTheServerWouldDerive() {
        val gyms = StrengthPreferences(barKg = 15.0, collarKg = 2.5, plates = listOf(PlateStock(25.0, 100))).gymList()
        val kilo = gyms.activeGym("kg")
        assertEquals(DEFAULT_KG_GYM_ID, kilo.id)
        assertEquals(15.0, kilo.bar, 0.0)
        assertTrue(15.0 in kilo.bars)
        assertTrue(kilo.collarOn)
        assertEquals(listOf(GymPlate(25.0, null)), kilo.plates)
        assertEquals(DEFAULT_LB_GYM_ID, gyms.activeGym("lb").id)
        assertEquals(45.0, gyms.activeGym("lb").bar, 0.0)
    }

    @Test
    fun setsLoadFromTheActiveGymOfTheirUnit() {
        val preferences = StrengthPreferences(gyms = listOf(kilos, travel, other.copy(bar = 35.0)))
        assertEquals("home", preferences.gymList().activeGym("kg").id)
        assertEquals(45.0, plateKit("lb", null, preferences).bar, 0.0)

        val switched = preferences.copy(gyms = preferences.gyms.withActive("box"))
        assertEquals(35.0, plateKit("lb", null, switched).bar, 0.0)
        assertEquals("home", switched.gymList().activeGym("kg").id)
    }

    @Test
    fun unlimitedPlatesHaveNoCapAndCountedOnesDo() {
        val unlimited = gymKit(kilos)
        assertEquals(listOf(PlateStock(25.0, 5), PlateStock(15.0, 1)), unlimited.load(300.0).perSide)

        val two = gymKit(kilos.copy(plates = listOf(GymPlate(25.0, 2))))
        val load = two.load(300.0)
        assertEquals(listOf(PlateStock(25.0, 1)), load.perSide)
        assertEquals(230.0, load.shortKg, 1e-9)
    }

    @Test
    fun theCollarCountsOnlyWhileItIsOn() {
        assertEquals(0.0, gymKit(kilos).collar, 0.0)
        val on = gymKit(kilos.copy(collarOn = true))
        assertEquals(2.5, on.collar, 0.0)
        assertEquals(listOf(PlateStock(25.0, 1)), on.load(75.0).perSide)
    }

    @Test
    fun aPlateKeepsTheColourTheLifterGaveIt() {
        val kit = gymKit(kilos.copy(plates = listOf(GymPlate(25.0, null, "#123456"), GymPlate(20.0))))
        assertEquals("#123456", kit.colour(25.0))
        assertNull(kit.colour(20.0))
    }

    @Test
    fun anExerciseBarWinsAndBecomesTheNearestPoundBar() {
        val preferences = StrengthPreferences(gyms = listOf(kilos, travel))
        assertEquals(15.0, plateKit("kg", 15.0, preferences).bar, 0.0)
        // 15 kg is 33 lb: the US gym's 35 lb bar is the nearest it has.
        assertEquals(35.0, plateKit("lb", 15.0, preferences).bar, 0.0)
    }

    @Test
    fun theLastGymOfAUnitStaysAndAnotherTakesOverWhenTheActiveOneGoes() {
        val gyms = listOf(kilos, travel, other)
        assertNull(gyms.withoutGym("home"))
        val left = gyms.withoutGym("hotel")!!
        assertEquals("box", left.activeGym("lb").id)
        assertTrue(left.first { it.id == "box" }.active)
    }
}
