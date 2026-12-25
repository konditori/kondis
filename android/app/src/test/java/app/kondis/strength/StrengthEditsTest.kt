package app.kondis.strength

import app.kondis.data.remote.RealtimeActivityEvent
import app.kondis.model.Coordinates
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class StrengthEditsTest {
    private val sets =
        listOf(
            StrengthSet("w", 0.5, "warmup"),
            StrengthSet("a", 1.0),
            StrengthSet("b", 2.0),
        )
    private val block = StrengthBlock("block", "squat", 1.0, sets = sets)

    @Test
    fun movingASetUpSwapsPlacesWithTheOneBefore() {
        val ops = moveSetOps(block, sets[1], up = true)
        val moved =
            ops.associate {
                it.getValue("id").jsonPrimitive.content to
                    it.getValue("position").jsonPrimitive.double
            }
        assertEquals(mapOf("a" to 0.5, "w" to 1.0), moved)
    }

    @Test
    fun theLastSetCannotMoveDown() {
        assertTrue(moveSetOps(block, sets[2], up = false).isEmpty())
    }

    @Test
    fun movingAnExerciseDownSwapsPlacesWithTheNextOne() {
        val blocks = listOf(block, StrengthBlock("next", "bench", 2.0))
        val ops = moveBlockOps(blocks, block, up = false)
        val moved =
            ops.associate {
                it.getValue("id").jsonPrimitive.content to
                    it.getValue("position").jsonPrimitive.double
            }
        assertEquals(mapOf("block" to 2.0, "next" to 1.0), moved)
        // A block upsert carries the block's own fields, never its sets.
        assertTrue(ops.none { it.containsKey("sets") })
    }

    @Test
    fun checkingOffTheOpenSetsGivesThemTheirTargets() {
        val at = Instant.parse("2026-12-01T10:00:00Z")
        val planned = StrengthSet("planned", 1.0, targetWeightKg = 100.0, targetReps = 5)
        val changed = planned.copy(id = "changed", weightKg = 90.0, reps = 8)
        val done = planned.copy(id = "done", completedAt = "2026-12-01T09:00:00Z")

        val ops = completeOpenSetOps(listOf(block.copy(sets = listOf(planned, changed, done))), at)

        assertEquals(
            listOf(
                setUpsert("block", planned.copy(weightKg = 100.0, reps = 5, completedAt = at.toString())),
                setUpsert("block", changed.copy(completedAt = at.toString())),
            ),
            ops,
        )
    }

    @Test
    fun aSetMarkedMaxRepsIsSentWithTheFlag() {
        val op = setUpsert("block", sets[1].copy(maxReps = true))
        assertEquals("true", op.getValue("maxReps").jsonPrimitive.content)
    }

    private val gym = Coordinates(59.3293, 18.0686)
    private val workout = StrengthWorkout("workout", "Legs", "active", "2026-12-17T07:00:00Z")

    private fun applied(
        workout: StrengthWorkout,
        op: JsonObject,
    ) = applyStrengthOp(
        workout,
        buildJsonObject {
            op.forEach { (key, value) -> put(key, value) }
            put("at", "2026-12-17T07:00:05Z")
        },
    )

    @Test
    fun aTypedValueIsSavedOnTheSetAsItIsNow() {
        // The keypad opened on the reps before the new weight was saved and the set was checked off.
        val opened = sets[1].copy(weightKg = 80.0, reps = 5)
        val now = opened.copy(weightKg = 82.5, completedAt = "2026-12-01T10:00:00Z")
        val current = block.copy(sets = listOf(sets[0], now))
        val workout = StrengthWorkout("workout", "Legs", startedAt = "2026-12-01T09:00:00Z", blocks = listOf(current))

        assertEquals(current to now.copy(reps = 8), workout.withEntry(opened.copy(reps = 8), "reps"))
        assertEquals(
            current to now.copy(weightKg = 85.0, enteredUnit = "lb"),
            workout.withEntry(opened.copy(weightKg = 85.0, enteredUnit = "lb"), "weight"),
        )
        assertNull(workout.withEntry(sets[2], "reps"))
    }

    @Test
    fun aLocationIsSentAsAWorkoutUpdate() {
        val op = locationEdit(gym)
        assertEquals("workout.update", op.getValue("type").jsonPrimitive.content)
        val location = op.getValue("location").jsonObject
        assertEquals(59.3293, location.getValue("latitude").jsonPrimitive.double, 0.0)
        assertEquals(18.0686, location.getValue("longitude").jsonPrimitive.double, 0.0)
        // Only the location: an omitted field keeps its value on the server, a sent null would clear it.
        assertEquals(setOf("type", "location"), op.keys)
    }

    @Test
    fun aClearedLocationIsSentAsNull() {
        assertEquals(JsonNull, locationEdit(null).getValue("location"))
    }

    @Test
    fun theCachedWorkoutTakesTheLocationAtOnce() {
        val located = applied(workout, locationEdit(gym))
        assertEquals(gym, located.location)
        // Other workout updates leave it, and a null clears it.
        assertEquals(gym, applied(located, restEdit(60)).location)
        assertNull(applied(located, locationEdit(null)).location)
    }

    @Test
    fun aWorkoutWithoutAPositionWantsOne() {
        assertTrue(needsLocation(workout, "workout", emptySet()))
    }

    @Test
    fun aPositionIsSentOnlyOnce() {
        // Queued: the cache shows it applied, so the next try finds the workout located.
        assertFalse(needsLocation(applied(workout, locationEdit(gym)), "workout", emptySet()))
        // From the server, after a restart.
        assertFalse(needsLocation(workout.copy(location = gym), "workout", emptySet()))
        // Sent to a server that dropped it: not again in this process.
        assertFalse(needsLocation(workout, "workout", setOf("workout")))
    }

    @Test
    fun onlyTheActiveCachedWorkoutWantsAPosition() {
        assertFalse(needsLocation(null, "workout", emptySet()))
        assertFalse(needsLocation(workout, "another", emptySet()))
        assertFalse(needsLocation(workout.copy(status = "finished"), "workout", emptySet()))
    }

    @Test
    fun aCachedWorkoutKeepsItsLocation() {
        val cached = strengthJson.encodeToString(StrengthWorkout.serializer(), workout.copy(location = gym))
        assertEquals(gym, strengthJson.decodeFromString<StrengthWorkout>(cached).location)
        // A workout cached, or sent by a server, before locations has none.
        val old = """{"id":"w","name":"Legs","startedAt":"2026-12-17T07:00:00Z"}"""
        assertNull(strengthJson.decodeFromString<StrengthWorkout>(old).location)
    }

    @Test
    fun anEventIsNewsOnlyWhenTheCacheIsBehind() {
        fun event(
            status: String?,
            revision: Int?,
            id: String = "workout",
        ) = RealtimeActivityEvent("strength-workout.updated", id, revision, status)
        val cached = workout.copy(revision = 4)
        assertTrue(event("active", 5).isNewsFor(cached))
        assertFalse(event("active", 4).isNewsFor(cached))
        assertFalse(event("active", 3).isNewsFor(cached))
        assertFalse(event("active", null).isNewsFor(cached))
        assertFalse(event("active", 5, "another").isNewsFor(cached))
        // The end of the workout always counts, and one started elsewhere opens here.
        assertTrue(event("finished", 4).isNewsFor(cached))
        assertTrue(event("discarded", null).isNewsFor(cached))
        assertTrue(event("active", 1).isNewsFor(null))
        // Once it has closed here, its end is old news.
        assertFalse(event("finished", 5).isNewsFor(null))
    }
}
