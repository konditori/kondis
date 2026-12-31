package app.kondis.strength

import app.kondis.data.remote.RealtimeActivityEvent
import app.kondis.model.Coordinates
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.time.Duration
import java.time.Instant
import java.util.UUID

internal val strengthJson =
    Json {
        ignoreUnknownKeys = true
        explicitNulls = true
        encodeDefaults = true
    }

/** Whether a strength-workout event says something the [cached] active workout does not have. */
internal fun RealtimeActivityEvent.isNewsFor(cached: StrengthWorkout?): Boolean {
    // A workout finished or discarded elsewhere, on the web say, closes here too.
    val over = status == "finished" || status == "discarded"
    if (cached == null) return !over
    return cached.id == activityId && (over || (revision ?: 0) > cached.revision)
}

internal fun strengthId() = UUID.randomUUID().toString()

internal fun blockUpsert(block: StrengthBlock): JsonObject =
    buildJsonObject {
        put("type", "block.upsert")
        val fields = strengthJson.encodeToJsonElement(block) as JsonObject
        fields.filterKeys { it != "sets" }.forEach { (key, value) -> put(key, value) }
    }

internal fun setUpsert(
    blockId: String,
    set: StrengthSet,
): JsonObject =
    buildJsonObject {
        put("type", "set.upsert")
        put("blockId", blockId)
        (strengthJson.encodeToJsonElement(set) as JsonObject).forEach { (key, value) -> put(key, value) }
    }

/** The set checked off at [at]. Empty values take the set's targets, which are what the lifter sees. */
internal fun StrengthSet.completed(at: Instant): StrengthSet =
    copy(
        completedAt = at.toString(),
        weightKg = weightKg ?: targetWeightKg,
        reps = reps ?: targetReps,
    )

/** Checks off every set of [blocks] that is still open. */
internal fun completeOpenSetOps(
    blocks: List<StrengthBlock>,
    at: Instant,
): List<JsonObject> =
    blocks.flatMap { block ->
        block.sets.filter { it.completedAt == null }.map { setUpsert(block.id, it.completed(at)) }
    }

/** Puts the sets of [blocks] that were open back as they were, after [completeOpenSetOps] checked them off. */
internal fun reopenSetOps(blocks: List<StrengthBlock>): List<JsonObject> =
    blocks.flatMap { block -> block.sets.filter { it.completedAt == null }.map { setUpsert(block.id, it) } }

internal fun removeStrengthItem(
    type: String,
    id: String,
): JsonObject =
    buildJsonObject {
        put("type", type)
        put("id", id)
    }

internal fun restEdit(
    seconds: Int,
    now: Instant = Instant.now(),
): JsonObject =
    buildJsonObject {
        put("type", "workout.update")
        put(
            "rest",
            if (seconds <= 0) {
                JsonNull
            } else {
                buildJsonObject {
                    put("startedAt", now.toString())
                    put("endsAt", now.plusSeconds(seconds.toLong()).toString())
                }
            },
        )
    }

/**
 * The set as it is now, with only [field] as entered in [typed], and its block. A copy taken when the keypad opened may
 * miss a value saved or a set checked off since. Null when the set is gone.
 */
internal fun StrengthWorkout.withEntry(
    typed: StrengthSet,
    field: String,
): Pair<StrengthBlock, StrengthSet>? {
    val block = blocks.find { block -> block.sets.any { it.id == typed.id } } ?: return null
    val set = block.sets.first { it.id == typed.id }
    return block to
        when (field) {
            "weight" -> set.copy(weightKg = typed.weightKg, enteredUnit = typed.enteredUnit)
            "reps" -> set.copy(reps = typed.reps)
            "duration" -> set.copy(durationSeconds = typed.durationSeconds)
            else -> set.copy(distanceM = typed.distanceM)
        }
}

/** Sets where the workout is done; null clears it. */
internal fun locationEdit(location: Coordinates?): JsonObject =
    buildJsonObject {
        put("type", "workout.update")
        put("location", location?.let { strengthJson.encodeToJsonElement(it) } ?: JsonNull)
    }

/**
 * Whether the active workout [workoutId] still wants its position: it is the cached one, it has none, and none was
 * sent for it already. A queued location edit counts as set, since the cache shows the queued edits applied.
 */
internal fun needsLocation(
    workout: StrengthWorkout?,
    workoutId: String,
    sent: Set<String>,
): Boolean = workout?.id == workoutId && workout.status == "active" && workout.location == null && workoutId !in sent

internal fun applyStrengthOp(
    workout: StrengthWorkout,
    op: JsonObject,
): StrengthWorkout {
    val id = op["id"]?.jsonPrimitive?.content
    return when (op["type"]?.jsonPrimitive?.content) {
        "block.upsert" -> {
            val block = strengthJson.decodeFromJsonElement<StrengthBlock>(op)
            val previous = workout.blocks.find { it.id == block.id }
            workout.copy(
                blocks =
                    (
                        workout.blocks.filterNot { it.id == block.id } +
                            block.copy(sets = previous?.sets.orEmpty())
                    ).sortedBy { it.position },
            )
        }

        "block.delete" -> {
            workout.copy(blocks = workout.blocks.filterNot { it.id == id })
        }

        "set.upsert" -> {
            val set = strengthJson.decodeFromJsonElement<StrengthSet>(op)
            val blockId = op.getValue("blockId").jsonPrimitive.content
            workout.copy(
                blocks =
                    workout.blocks.map { block ->
                        if (block.id ==
                            blockId
                        ) {
                            block.copy(sets = (block.sets.filterNot { it.id == id } + set).sortedBy { it.position })
                        } else {
                            block
                        }
                    },
            )
        }

        "set.delete" -> {
            workout.copy(
                blocks =
                    workout.blocks.map { block ->
                        block.copy(
                            sets =
                                block.sets.filterNot {
                                    it.id ==
                                        id
                                },
                        )
                    },
            )
        }

        "workout.update" -> {
            var result =
                workout.copy(
                    name = op["name"]?.jsonPrimitive?.contentOrNull ?: workout.name,
                    notes = if (op.containsKey("notes")) op["notes"]?.jsonPrimitive?.contentOrNull else workout.notes,
                )
            val at = op.getValue("at").jsonPrimitive.content
            when (op["paused"]?.jsonPrimitive?.content) {
                "true" -> {
                    if (workout.pausedAt == null) result = result.copy(pausedAt = at)
                }

                "false" -> {
                    workout.pausedAt?.let { paused ->
                        val seconds =
                            Duration
                                .between(
                                    Instant.parse(paused),
                                    Instant.parse(at),
                                ).seconds
                                .coerceAtLeast(0)
                                .toInt()
                        result = result.copy(pausedAt = null, pausedSeconds = workout.pausedSeconds + seconds)
                    }
                }
            }
            if (op.containsKey("rest")) {
                val rest = op["rest"] as? JsonObject
                result =
                    result.copy(
                        restStartedAt = rest?.get("startedAt")?.jsonPrimitive?.content,
                        restEndsAt = rest?.get("endsAt")?.jsonPrimitive?.content,
                    )
            }
            if (op.containsKey("location")) {
                val location = op["location"] as? JsonObject
                result = result.copy(location = location?.let { strengthJson.decodeFromJsonElement<Coordinates>(it) })
            }
            result
        }

        else -> {
            workout
        }
    }
}

/**
The upserts that swap [set] with its neighbour in [block], one place earlier when [up] is true. Empty when [set] is
already first or last.
*/
internal fun moveSetOps(
    block: StrengthBlock,
    set: StrengthSet,
    up: Boolean,
): List<JsonObject> {
    val sets = block.sets.sortedBy { it.position }
    val index = sets.indexOfFirst { it.id == set.id }
    val other = sets.getOrNull(if (up) index - 1 else index + 1) ?: return emptyList()
    if (index < 0) return emptyList()
    return listOf(
        setUpsert(block.id, sets[index].copy(position = other.position)),
        setUpsert(block.id, other.copy(position = sets[index].position)),
    )
}

/** The upserts that swap [block] with the exercise before it, or after it when [up] is false. */
internal fun moveBlockOps(
    blocks: List<StrengthBlock>,
    block: StrengthBlock,
    up: Boolean,
): List<JsonObject> {
    val sorted = blocks.sortedBy { it.position }
    val index = sorted.indexOfFirst { it.id == block.id }
    val other = sorted.getOrNull(if (up) index - 1 else index + 1) ?: return emptyList()
    if (index < 0) return emptyList()
    return listOf(
        blockUpsert(sorted[index].copy(position = other.position)),
        blockUpsert(other.copy(position = sorted[index].position)),
    )
}
