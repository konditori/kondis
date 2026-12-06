package app.kondis.strength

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
            result
        }

        else -> {
            workout
        }
    }
}
