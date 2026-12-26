package app.kondis.data.settings

import android.app.Application
import android.security.NetworkSecurityPolicy
import androidx.test.core.app.ApplicationProvider
import app.kondis.data.FakeAndroidKeyStore
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.failureReason
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class PlainHttpServerTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val settings =
        SettingsRepository(context, SecureSessionStore(context.also { FakeAndroidKeyStore.install() }))

    /** The release app forbids plain HTTP in its manifest, and the debug app allows it. */
    private fun allowPlainHttp(allowed: Boolean) {
        ReflectionHelpers.callInstanceMethod<Unit>(
            NetworkSecurityPolicy.getInstance(),
            "setCleartextTrafficPermitted",
            ClassParameter.from(Boolean::class.java, allowed),
        )
    }

    @After
    fun tearDown() = allowPlainHttp(true)

    @Test
    fun `the release app says that a server needs HTTPS`() =
        runBlocking {
            settings.setServerUrl("https://kondis.example")
            allowPlainHttp(false)

            val error = runCatching { settings.setServerUrl("http://192.168.1.10:2293") }.exceptionOrNull()

            assertEquals(
                "The app can only connect to servers with HTTPS. Enter an address that starts with https://",
                error?.failureReason(),
            )
            assertEquals("https://kondis.example", settings.settings.first().serverUrl)
        }

    @Test
    fun `the debug app takes a server without HTTPS`() =
        runBlocking {
            allowPlainHttp(true)

            settings.setServerUrl("http://192.168.1.10:2293")

            assertEquals("http://192.168.1.10:2293", settings.settings.first().serverUrl)
        }
}
