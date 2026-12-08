package app.kondis.ui.theme

import androidx.compose.material3.contentColorFor
import org.junit.Assert.assertEquals
import org.junit.Test

class ThemeTest {
    /**
     * Sheets, menus and dialogs take their text color from contentColorFor, which picks a role by matching
     * the container's value. A container that shares its value with surfaceVariant gets muted text.
     */
    @Test
    fun `containers that hold text get body text`() {
        for (palette in listOf(LightPalette, DarkPalette)) {
            val scheme = palette.toColorScheme()
            val containers =
                mapOf(
                    "background" to scheme.background,
                    "surface" to scheme.surface,
                    "surfaceContainerLow (sheets)" to scheme.surfaceContainerLow,
                    "surfaceContainer (menus)" to scheme.surfaceContainer,
                    "surfaceContainerHigh (dialogs)" to scheme.surfaceContainerHigh,
                )
            for ((role, color) in containers) {
                val theme = if (palette.isDark) "dark" else "light"
                assertEquals("$role in $theme", palette.text, scheme.contentColorFor(color))
            }
        }
    }
}
