package app.kondis.strength

import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

class StrengthCalcTest {
    private val fixtures =
        strengthJson
            .parseToJsonElement(
                File("../../server/src/strength/fixtures.json").readText(),
            ).jsonObject

    @Test
    fun `estimates match shared fixtures`() {
        fixtures.getValue("e1rm").jsonArray.forEach { row ->
            val fields = row.jsonObject
            assertEquals(
                fields.getValue("expected").jsonPrimitive.doubleOrNull,
                estimatedMax(
                    fields.getValue("weightKg").jsonPrimitive.double,
                    fields.getValue("reps").jsonPrimitive.int,
                    fields.getValue("formula").jsonPrimitive.content,
                ),
            )
        }
    }

    @Test
    fun `barbell loading matches shared fixtures`() {
        fixtures.getValue("plates").jsonArray.forEach { row ->
            val fields = row.jsonObject
            val expected = fields.getValue("expected").jsonObject
            val load =
                loadPlates(
                    fields.getValue("targetKg").jsonPrimitive.double,
                    fields.getValue("barKg").jsonPrimitive.double,
                    strengthJson.decodeFromJsonElement(fields.getValue("plates")),
                    fields.getValue("collarKg").jsonPrimitive.double,
                )
            assertEquals(
                strengthJson.decodeFromJsonElement<List<PlateStock>>(expected.getValue("perSide")),
                load.perSide,
            )
            assertEquals(expected.getValue("totalKg").jsonPrimitive.double, load.totalKg, 0.0001)
            assertEquals(expected.getValue("shortKg").jsonPrimitive.double, load.shortKg, 0.0001)
        }
    }

    @Test
    fun `warmups match shared fixtures`() {
        fixtures.getValue("warmups").jsonArray.forEach { row ->
            val fields = row.jsonObject
            val expected =
                fields.getValue("expected").jsonArray.map {
                    it.jsonObject
                        .getValue("weightKg")
                        .jsonPrimitive.double to
                        it.jsonObject
                            .getValue("reps")
                            .jsonPrimitive.int
                }
            assertEquals(
                expected,
                warmups(
                    fields.getValue("workingKg").jsonPrimitive.double,
                    fields.getValue("barKg").jsonPrimitive.double,
                    fields.getValue("smallestPlateKg").jsonPrimitive.double,
                ),
            )
        }
    }

    @Test
    fun `checking and unchecking a cached set preserves its values`() {
        val stamp = "2026-12-06T09:30:00Z"
        val set = StrengthSet("set", 1.0, weightKg = 82.5, reps = 5, note = "Keep ribs down")
        val block = StrengthBlock("block", "exercise", 1.0, sets = listOf(set))
        val workout = StrengthWorkout("workout", "Squat", "active", stamp, blocks = listOf(block))
        val done = applyStrengthOp(workout, setUpsert(block.id, set.copy(completedAt = stamp)))
        assertEquals(
            stamp,
            done.blocks
                .single()
                .sets
                .single()
                .completedAt,
        )
        assertEquals(workout, applyStrengthOp(done, setUpsert(block.id, set)))
    }

    private fun records(vararg sets: StrengthSet): LocalRecords =
        localRecords(
            StrengthDocument(
                StrengthWorkout(
                    id = "w",
                    name = "Legs",
                    startedAt = "2026-12-07T10:00:00Z",
                    blocks = listOf(StrengthBlock("b", "squat", 1.0, sets = sets.toList())),
                ),
                StrengthContext(),
            ),
        )

    private fun set(
        id: String,
        weightKg: Double,
        reps: Int,
        done: Boolean = false,
        kind: String = "working",
    ) = StrengthSet(
        id,
        id.hashCode().toDouble(),
        kind,
        weightKg = weightKg,
        reps = reps,
        completedAt = if (done) "2026-12-07T10:05:00Z" else null,
    )

    @Test
    fun `only the first of identical open sets is a pending record`() {
        assertEquals(
            LocalRecords(pending = setOf("1")),
            records(set("w", 20.0, 10, kind = "warmup"), set("1", 40.0, 5), set("2", 40.0, 5), set("3", 40.0, 5)),
        )
    }

    @Test
    fun `a done first set keeps its record and the same sets after it get none`() {
        assertEquals(
            LocalRecords(done = setOf("1")),
            records(set("1", 40.0, 5, done = true), set("2", 40.0, 5), set("3", 40.0, 5)),
        )
    }

    @Test
    fun `a heavier open set after a planned one is pending too`() {
        assertEquals(LocalRecords(pending = setOf("1", "2")), records(set("1", 40.0, 5), set("2", 45.0, 5)))
    }
}
