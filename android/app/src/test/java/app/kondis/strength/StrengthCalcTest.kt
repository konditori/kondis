package app.kondis.strength

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

    private fun JsonElement.doubleOrNullValue(): Double? = (this as? JsonPrimitive)?.doubleOrNull

    private fun JsonElement.intOrNullValue(): Int? = (this as? JsonPrimitive)?.intOrNull

    @Test
    fun `warm-ups match shared fixtures`() {
        fixtures.getValue("warmups").jsonArray.forEach { row ->
            val fields = row.jsonObject
            val expected =
                fields.getValue("expected").jsonArray.map {
                    WarmupSet(
                        it.jsonObject
                            .getValue("weightKg")
                            .jsonPrimitive.double,
                        it.jsonObject
                            .getValue("reps")
                            .jsonPrimitive.int,
                    )
                }
            assertEquals(
                expected,
                generateWarmups(
                    fields.getValue("workingKg").jsonPrimitive.double,
                    fields.getValue("barKg").jsonPrimitive.double,
                    fields.getValue("smallestPlateKg").jsonPrimitive.double,
                ),
            )
        }
    }

    @Test
    fun `estimates with reps in reserve match shared fixtures`() {
        fixtures.getValue("effort").jsonArray.forEach { row ->
            val fields = row.jsonObject
            assertEquals(
                fields.toString(),
                fields.getValue("expected").doubleOrNullValue(),
                estimateWithEffort(
                    fields.getValue("weightKg").jsonPrimitive.double,
                    fields.getValue("reps").jsonPrimitive.int,
                    fields.getValue("rpe").doubleOrNullValue(),
                    fields.getValue("rir").intOrNullValue(),
                    fields.getValue("formula").jsonPrimitive.content,
                ),
            )
        }
    }

    @Test
    fun `set stats match shared fixtures`() {
        fixtures.getValue("setStats").jsonArray.forEach { row ->
            val fields = row.jsonObject
            val history = fields.getValue("history").jsonObject
            val set = fields.getValue("set").jsonObject
            val expected = fields.getValue("expected") as? JsonObject
            assertEquals(
                fields.getValue("name").jsonPrimitive.content,
                expected?.let {
                    SetStats(
                        it.getValue("e1rm").doubleOrNullValue(),
                        it.getValue("effortE1rm").doubleOrNullValue(),
                        it.getValue("bestE1rm").doubleOrNullValue(),
                        it.getValue("percentOfBest").intOrNullValue(),
                        it.getValue("bestReps").intOrNullValue(),
                    )
                },
                setStats(
                    StrengthBests(
                        "lift",
                        history.getValue("e1rm").doubleOrNullValue(),
                        history.getValue("heaviestKg").doubleOrNullValue(),
                        strengthJson.decodeFromJsonElement(history.getValue("repsByWeight")),
                    ),
                    set.getValue("weightKg").doubleOrNullValue(),
                    set.getValue("reps").intOrNullValue(),
                    set.getValue("rpe").doubleOrNullValue(),
                    set.getValue("rir").intOrNullValue(),
                    fields.getValue("formula").jsonPrimitive.content,
                ),
            )
        }
    }

    private val barbell = StrengthExercise("bench", "Bench press", "barbell", "weight_reps")

    @Test
    fun `warm-ups replace the open ones and keep the ones done`() {
        val block =
            StrengthBlock(
                "b",
                "bench",
                1.0,
                sets =
                    listOf(
                        StrengthSet(
                            "done",
                            1.0,
                            "warmup",
                            weightKg = 20.0,
                            reps = 10,
                            completedAt = "2026-12-07T10:00:00Z",
                        ),
                        StrengthSet("open", 2.0, "warmup", weightKg = 50.0, reps = 5),
                        StrengthSet("work", 3.0, "working", targetWeightKg = 102.5, targetReps = 5),
                    ),
            )
        var id = 0
        val plan = planWarmups(block, barbell, StrengthPreferences()) { "new${id++}" }!!
        assertEquals(102.5, plan.working, 0.0)
        assertEquals("kg", plan.unit)
        assertEquals(listOf("open"), plan.remove)
        assertEquals(listOf(40.0, 60.0, 75.0, 85.0), plan.add.map { it.weightKg })
        assertEquals(listOf(5, 3, 2, 1), plan.add.map { it.reps })
        assertTrue(plan.add.all { it.kind == "warmup" && it.position > 1.0 && it.position < 3.0 })
        assertEquals(plan.add.map { it.position }.sorted(), plan.add.map { it.position })
    }

    @Test
    fun `warm-ups for dumbbells step by the exercise's increment and skip the empty bar`() {
        val dumbbell =
            StrengthExercise(
                "row",
                "Row",
                "dumbbell",
                "weight_reps",
                preference = ExercisePreference(incrementKg = 2.0),
            )
        val block = StrengthBlock("b", "row", 1.0, sets = listOf(StrengthSet("work", 1.0, weightKg = 30.0, reps = 8)))
        val plan = planWarmups(block, dumbbell, StrengthPreferences()) { "id" }!!
        assertEquals(listOf(12.0, 18.0, 22.0, 24.0), plan.add.map { it.weightKg })
    }

    @Test
    fun `no warm-ups without a working weight or for lifts not done with weight`() {
        val empty = StrengthBlock("b", "bench", 1.0, sets = listOf(StrengthSet("work", 1.0)))
        assertNull(planWarmups(empty, barbell, StrengthPreferences()))
        val light = StrengthBlock("b", "bench", 1.0, sets = listOf(StrengthSet("work", 1.0, weightKg = 20.0, reps = 5)))
        assertNull(planWarmups(light, barbell, StrengthPreferences()))
        val plank = StrengthExercise("plank", "Plank", "bodyweight", "duration")
        assertNull(planWarmups(light, plank, StrengthPreferences()))
    }

    @Test
    fun `warm-ups in pounds load from the pound gym`() {
        val block =
            StrengthBlock(
                "b",
                "bench",
                1.0,
                sets = listOf(StrengthSet("work", 1.0, weightKg = 225 * KG_PER_LB, enteredUnit = "lb", reps = 5)),
            )
        val plan = planWarmups(block, barbell, StrengthPreferences()) { "id" }!!
        assertEquals("lb", plan.unit)
        assertEquals(225.0, plan.working, 0.0001)
        assertTrue(plan.add.all { it.enteredUnit == "lb" })
        assertEquals(45.0, plan.add.first().weightKg!! / KG_PER_LB, 0.0001)
    }

    @Test
    fun `an effort reads on the set's scale, then the exercise's, then RPE`() {
        val plain = StrengthSet("a", 1.0)
        val block = StrengthBlock("b", "bench", 1.0, sets = listOf(plain))
        assertEquals("rpe", effortScale(plain, block, barbell))
        assertEquals("rir", effortScale(plain.copy(rir = 2), block, barbell))
        assertEquals(
            "rir",
            effortScale(plain, block.copy(sets = listOf(plain, StrengthSet("c", 2.0, rir = 1))), barbell),
        )
        val rirLift = barbell.copy(preference = ExercisePreference(effort = "rir"))
        assertEquals("rir", effortScale(plain, block, rirLift))
        assertEquals("rpe", effortScale(plain.copy(rpe = 8.0), block, rirLift))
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
