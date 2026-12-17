package app.kondis.ui.record

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Colours for the live map. The ground is a cool neutral so the rust route and the orange
 * arrow are the only warm marks on screen; nothing on the map itself is yellow or orange.
 */
data class MapPalette(
    val ground: String,
    val residential: String,
    val park: String,
    val wood: String,
    val grass: String,
    val sand: String,
    val sport: String,
    val cemetery: String,
    val hospital: String,
    val school: String,
    val water: String,
    val waterLine: String,
    val building: String,
    val buildingEdge: String,
    val aeroway: String,
    val road: String,
    val roadCasing: String,
    val major: String,
    val majorCasing: String,
    val motorway: String,
    val motorwayCasing: String,
    val path: String,
    val rail: String,
    val boundary: String,
    val label: String,
    val labelMuted: String,
    val waterLabel: String,
    val halo: String,
)

val LightMapPalette =
    MapPalette(
        ground = "#EDEFEA",
        residential = "#E7E9E3",
        park = "#D6E3CF",
        wood = "#C9DABF",
        grass = "#DCE6D4",
        sand = "#EEEAD9",
        sport = "#D9E4D2",
        cemetery = "#D7E0CF",
        hospital = "#ECE3E3",
        school = "#E8E8DD",
        water = "#AECAD6",
        waterLine = "#9DBFCD",
        building = "#DFE0DA",
        buildingEdge = "#CDCFC8",
        aeroway = "#E3E5E0",
        road = "#FFFFFF",
        roadCasing = "#CDD1CB",
        major = "#FFFFFF",
        majorCasing = "#B4BAB3",
        motorway = "#F4F5F2",
        motorwayCasing = "#A3AAA2",
        path = "#8A867B",
        rail = "#B4B7B1",
        boundary = "#9A9E98",
        label = "#45423D",
        labelMuted = "#6E6A63",
        waterLabel = "#4D6E7C",
        halo = "#EDEFEA",
    )

val DarkMapPalette =
    MapPalette(
        ground = "#1F2120",
        residential = "#222423",
        park = "#243026",
        wood = "#26332A",
        grass = "#232C24",
        sand = "#2A2925",
        sport = "#25302A",
        cemetery = "#242E26",
        hospital = "#2C2627",
        school = "#29291F",
        water = "#1B2A31",
        waterLine = "#22343C",
        building = "#2B2D2B",
        buildingEdge = "#353835",
        aeroway = "#2C2E2B",
        road = "#3C3E3B",
        roadCasing = "#2A2C2A",
        major = "#4D4F4B",
        majorCasing = "#2E302D",
        motorway = "#5A5C57",
        motorwayCasing = "#30322F",
        path = "#8A857C",
        rail = "#4A4C48",
        boundary = "#5F625D",
        label = "#DCD8D1",
        labelMuted = "#A39E96",
        waterLabel = "#8FB0BF",
        halo = "#1F2120",
    )

/** Layers of the base style a runner or rider has no use for mid-workout. */
private val droppedLayers =
    setOf(
        "natural_earth",
        "building-3d",
        "park_outline",
        "road_area_pattern",
        "road_one_way_arrow",
        "road_one_way_arrow_opposite",
        "highway-shield-us-interstate",
        "road_shield_us",
        "poi_r7",
        "poi_r20",
    )

private val json = Json { ignoreUnknownKeys = true }

/**
 * Recolours the bundled OpenFreeMap Liberty style ([base], a MapLibre style JSON) with [palette]:
 * quiet land and roads, footpaths drawn darker and dashed because that is where people run,
 * and names in the local language as they appear on street signs.
 */
fun themedMapStyle(
    base: String,
    palette: MapPalette,
): String {
    val style = json.parseToJsonElement(base).jsonObject
    val layers =
        style
            .getValue("layers")
            .jsonArray
            .map { it.jsonObject }
            .filterNot { it.string("id") in droppedLayers }
            .map { themedLayer(it, palette) }
    return JsonObject(style + ("layers" to JsonArray(layers))).toString()
}

private fun themedLayer(
    layer: JsonObject,
    palette: MapPalette,
): JsonObject {
    val id = layer.string("id")
    val type = layer.string("type")
    val paint = layer["paint"]?.jsonObject.orEmpty().toMutableMap()
    val extra = mutableMapOf<String, JsonElement>()

    fun set(
        property: String,
        value: String,
    ) {
        paint[property] = JsonPrimitive(value)
    }

    when (id) {
        "background" -> {
            set("background-color", palette.ground)
        }

        "park" -> {
            set("fill-color", palette.park)
            paint["fill-opacity"] = JsonPrimitive(1)
            paint.remove("fill-outline-color")
        }

        "landuse_residential" -> {
            set("fill-color", palette.residential)
        }

        "landcover_wood" -> {
            set("fill-color", palette.wood)
            paint["fill-opacity"] = JsonPrimitive(0.8)
        }

        "landcover_grass" -> {
            set("fill-color", palette.grass)
            paint["fill-opacity"] = JsonPrimitive(0.8)
        }

        "landcover_sand" -> {
            set("fill-color", palette.sand)
        }

        "landuse_pitch", "landuse_track" -> {
            set("fill-color", palette.sport)
        }

        "landuse_cemetery" -> {
            set("fill-color", palette.cemetery)
        }

        "landuse_hospital" -> {
            set("fill-color", palette.hospital)
        }

        "landuse_school" -> {
            set("fill-color", palette.school)
        }

        "water" -> {
            set("fill-color", palette.water)
        }

        "waterway_tunnel", "waterway_river", "waterway_other" -> {
            set("line-color", palette.waterLine)
        }

        "aeroway_fill" -> {
            set("fill-color", palette.aeroway)
        }

        "aeroway_runway", "aeroway_taxiway" -> {
            set("line-color", palette.road)
        }

        "building" -> {
            set("fill-color", palette.building)
            set("fill-outline-color", palette.buildingEdge)
            // The base style hands buildings over to the 3D layer above zoom 14; that layer is dropped.
            extra["maxzoom"] = JsonPrimitive(24)
        }

        "boundary_3", "boundary_2", "boundary_disputed" -> {
            set("line-color", palette.boundary)
        }

        else -> {
            when (type) {
                "symbol" -> if (paint.containsKey("text-color")) themeLabel(id, paint, palette)
                "line" -> roadRole(id)?.let { role -> themeRoad(role, paint, palette) }
            }
        }
    }

    val layout = layer["layout"]?.jsonObject?.let(::localNames)
    return JsonObject(
        layer + extra + ("paint" to JsonObject(paint)) + (layout?.let { mapOf("layout" to it) } ?: emptyMap()),
    )
}

private fun themeLabel(
    id: String,
    paint: MutableMap<String, JsonElement>,
    palette: MapPalette,
) {
    val (color, halo) =
        when {
            id.contains("water") -> palette.waterLabel to palette.water
            id.startsWith("poi") || id == "airport" || id == "highway-name-path" -> palette.labelMuted to palette.halo
            else -> palette.label to palette.halo
        }
    paint["text-color"] = JsonPrimitive(color)
    paint["text-halo-color"] = JsonPrimitive(halo)
    paint["text-halo-width"] = JsonPrimitive(1.4)
    paint["text-halo-blur"] = JsonPrimitive(0.3)
}

internal enum class RoadRole { Road, RoadCasing, Major, MajorCasing, Motorway, MotorwayCasing, Path, Rail }

/** What a line layer of the base style draws, read from its id. Null for lines that aren't roads or rails. */
internal fun roadRole(id: String): RoadRole? {
    val road = id.startsWith("road_") || id.startsWith("tunnel_") || id.startsWith("bridge_")
    if (!road) return null
    val major = id.contains("trunk_primary") || id.contains("secondary_tertiary") || id.contains("link")
    return when {
        id.contains("rail") -> RoadRole.Rail
        id.endsWith("_casing") && id.contains("motorway") -> RoadRole.MotorwayCasing
        id.endsWith("_casing") && id.contains("path_pedestrian") -> RoadRole.RoadCasing
        id.endsWith("_casing") && major -> RoadRole.MajorCasing
        id.endsWith("_casing") -> RoadRole.RoadCasing
        id.contains("path_pedestrian") -> RoadRole.Path
        id.contains("motorway") -> RoadRole.Motorway
        major -> RoadRole.Major
        else -> RoadRole.Road
    }
}

private fun themeRoad(
    role: RoadRole,
    paint: MutableMap<String, JsonElement>,
    palette: MapPalette,
) {
    val color =
        when (role) {
            RoadRole.Road -> palette.road
            RoadRole.RoadCasing -> palette.roadCasing
            RoadRole.Major -> palette.major
            RoadRole.MajorCasing -> palette.majorCasing
            RoadRole.Motorway -> palette.motorway
            RoadRole.MotorwayCasing -> palette.motorwayCasing
            RoadRole.Path -> palette.path
            RoadRole.Rail -> palette.rail
        }
    paint["line-color"] = JsonPrimitive(color)
    if (role == RoadRole.Path) {
        paint["line-dasharray"] = numbers(2.0, 1.2)
        paint["line-width"] =
            buildJsonArray {
                add("interpolate")
                add(
                    buildJsonArray {
                        add("exponential")
                        add(1.2)
                    },
                )
                add(buildJsonArray { add("zoom") })
                listOf<Number>(14, 1.0, 17, 2.0, 20, 4.0).forEach { add(JsonPrimitive(it)) }
            }
    }
}

/** Street signs carry the local name, so labels do too, falling back to English where there is none. */
private fun localNames(layout: JsonObject): JsonObject {
    val field = layout["text-field"] ?: return layout
    if (!field.toString().contains("name_en")) return layout
    val local =
        buildJsonArray {
            add("coalesce")
            add(
                buildJsonArray {
                    add("get")
                    add("name")
                },
            )
            add(
                buildJsonArray {
                    add("get")
                    add("name_en")
                },
            )
        }
    return JsonObject(layout + ("text-field" to local))
}

private fun numbers(vararg values: Double) = JsonArray(values.map(::JsonPrimitive))

private fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
