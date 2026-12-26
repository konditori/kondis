package app.kondis.ui.settings

import app.kondis.data.settings.AppSettings
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsUiStateTest {
    @Test
    fun `server is active only when an account is selected`() {
        assertFalse(SettingsUiState(settings = AppSettings()).serverActive)
        assertTrue(SettingsUiState(settings = AppSettings(accountId = "account")).serverActive)
    }
}
