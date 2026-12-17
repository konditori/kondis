package app.kondis.ui.record

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class MapStyleTest {
    private val base = File("src/main/assets/map/liberty.json").readText()

    private fun layers(palette: MapPalette): Map<String, JsonObject> =
        Json
            .parseToJsonElement(themedMapStyle(base, palette))
            .jsonObject
            .getValue("layers")
            .jsonArray
            .associate {
                it.jsonObject
                    .getValue("id")
                    .jsonPrimitive.content to it.jsonObject
            }

    private fun JsonObject.paint(property: String) = getValue("paint").jsonObject[property]?.jsonPrimitive?.content

    @Test
    fun `ground water and parks take the palette`() {
        val layers = layers(LightMapPalette)
        assertEquals(LightMapPalette.ground, layers.getValue("background").paint("background-color"))
        assertEquals(LightMapPalette.water, layers.getValue("water").paint("fill-color"))
        assertEquals(LightMapPalette.park, layers.getValue("park").paint("fill-color"))
    }

    @Test
    fun `no road on the map is drawn in the route's orange or yellow`() {
        val liberty = setOf("#fea", "#fc8", "#e9ac77", "#ffdaa6", "#fff4c6")
        val styled = themedMapStyle(base, LightMapPalette)
        liberty.forEach { assertFalse("still uses $it", styled.contains("\"$it\"")) }
    }

    @Test
    fun `footpaths are dark and dashed`() {
        val path = layers(LightMapPalette).getValue("road_path_pedestrian")
        assertEquals(LightMapPalette.path, path.paint("line-color"))
        assertTrue(path.getValue("paint").jsonObject.containsKey("line-dasharray"))
    }

    @Test
    fun `clutter layers are dropped`() {
        val layers = layers(DarkMapPalette)
        assertFalse("building-3d" in layers)
        assertFalse("road_one_way_arrow" in layers)
        assertFalse("natural_earth" in layers)
    }

    @Test
    fun `labels use the local name`() {
        val street = layers(LightMapPalette).getValue("highway-name-minor")
        val field =
            street
                .getValue("layout")
                .jsonObject
                .getValue("text-field")
                .toString()
        assertEquals("""["coalesce",["get","name"],["get","name_en"]]""", field)
        assertEquals(LightMapPalette.label, street.paint("text-color"))
    }

    @Test
    fun `road roles come from layer ids`() {
        assertEquals(RoadRole.MajorCasing, roadRole("road_trunk_primary_casing"))
        assertEquals(RoadRole.Major, roadRole("bridge_secondary_tertiary"))
        assertEquals(RoadRole.MotorwayCasing, roadRole("tunnel_motorway_link_casing"))
        assertEquals(RoadRole.Path, roadRole("bridge_path_pedestrian"))
        assertEquals(RoadRole.RoadCasing, roadRole("bridge_path_pedestrian_casing"))
        assertEquals(RoadRole.Rail, roadRole("road_transit_rail_hatching"))
        assertEquals(RoadRole.Road, roadRole("road_minor"))
        assertNull(roadRole("water"))
    }
}
