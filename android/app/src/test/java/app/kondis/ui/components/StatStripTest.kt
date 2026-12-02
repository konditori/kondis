package app.kondis.ui.components

import org.junit.Assert.assertEquals
import org.junit.Test

class StatStripTest {
    @Test
    fun `units split off formatted values`() {
        assertEquals("6.80" to "km", splitUnit("6.80 km"))
        assertEquals("5:02" to "/km", splitUnit("5:02 /km"))
        assertEquals("11.9" to "km/h", splitUnit("11.9 km/h"))
    }

    @Test
    fun `values without a unit stay whole`() {
        assertEquals("1:14:40" to null, splitUnit("1:14:40"))
        assertEquals("—" to null, splitUnit("—"))
        assertEquals("1 234" to null, splitUnit("1 234"))
    }
}
