package app.kondis

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import androidx.core.net.toUri
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class OAuthRedirectTest {
    private val app = ApplicationProvider.getApplicationContext<Application>()

    @Test
    fun `the redirect a browser opens as a link goes to the running app`() {
        val redirect = "org.kondis.app://kondis.org/oauth-callback?code=code-1&state=state-1".toUri()
        val link = Intent(Intent.ACTION_VIEW, redirect).addCategory(Intent.CATEGORY_BROWSABLE)
        val receivers = app.packageManager.queryIntentActivities(link, 0).map { it.activityInfo.name }
        assertEquals(listOf(OAuthRedirectActivity::class.java.name), receivers)

        val activity = Robolectric.buildActivity(OAuthRedirectActivity::class.java, link).create().get()

        val started = shadowOf(activity).nextStartedActivity
        assertEquals(ComponentName(app, MainActivity::class.java), started.component)
        assertEquals(redirect, started.data)
        assertEquals(
            Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP,
            started.flags,
        )
        assertEquals(true, activity.isFinishing)
    }
}
