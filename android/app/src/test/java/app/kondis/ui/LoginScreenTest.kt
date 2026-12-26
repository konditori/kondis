package app.kondis.ui

import android.app.Application
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.kondis.data.auth.ServerCapability
import app.kondis.data.settings.AppSettings
import app.kondis.ui.theme.KondisTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class LoginScreenTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun `the browser can be opened again without an error first`() {
        var opened = 0
        val gateway =
            ServerCapability.ExternalOAuth(
                resource = "https://kondis.example/api/v1",
                issuer = "https://login.example",
                authorizationEndpoint = "https://login.example/authorize",
                tokenEndpoint = "https://login.example/token",
                registrationEndpoint = null,
                scopes = emptyList(),
            )
        // A progress indicator that never ends keeps the screen busy.
        compose.mainClock.autoAdvance = false
        compose.setContent {
            KondisTheme {
                LoginScreen(
                    settings = AppSettings(serverUrl = "https://kondis.example"),
                    loginStage = LoginStage.OAuthReady("https://kondis.example", gateway),
                    errorMessage = null,
                    isReauth = true,
                    onCheckServer = {},
                    onStartBrowserSignIn = { opened++ },
                    onLogin = { _, _ -> },
                )
            }
        }

        compose.onNodeWithText("Retry in browser").performClick()

        assertEquals(1, opened)
    }
}
