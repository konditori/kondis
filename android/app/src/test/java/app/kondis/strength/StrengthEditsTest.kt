package app.kondis.strength

import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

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
    fun aSetMarkedMaxRepsIsSentWithTheFlag() {
        val op = setUpsert("block", sets[1].copy(maxReps = true))
        assertEquals("true", op.getValue("maxReps").jsonPrimitive.content)
    }
}
