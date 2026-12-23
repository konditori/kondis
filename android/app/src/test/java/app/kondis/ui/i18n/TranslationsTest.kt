package app.kondis.ui.i18n

import android.app.Application
import android.content.res.Configuration
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.Locale

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class TranslationsTest {
    private val context: Application = ApplicationProvider.getApplicationContext()

    private fun inLanguage(tag: String) =
        context.createConfigurationContext(
            Configuration(context.resources.configuration).apply { setLocale(Locale.forLanguageTag(tag)) },
        )

    @Test
    fun `a key is translated to the language of the screen that asks`() {
        repeat(2) {
            assertEquals("Back", inLanguage("en").tr("back"))
            assertEquals("Tillbaka", inLanguage("sv").tr("back"))
        }
        assertEquals("Kondis", context.tr("app_name"))
        assertEquals("3 of 25 sets", inLanguage("en").tr("strength_set_progress", 3, 25))
    }

    @Test
    fun `an unknown key fails every time`() {
        repeat(2) { assertThrows(IllegalStateException::class.java) { context.tr("no_such_key") } }
    }
}
