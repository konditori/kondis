package app.kondis.ui.profile

import android.app.Application
import android.os.Looper
import androidx.lifecycle.ViewModelStore
import app.kondis.data.CacheTestApp
import app.kondis.data.testActivity
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** What the You tab shows on later visits. Its view model lives on in between, as in the app. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ProfileRefreshTest {
    private val all = List(120) { testActivity(it) }
    private val app = CacheTestApp(all.drop(1))
    private val profile = app.profileViewModel()
    private val viewModels = ViewModelStore().apply { put("profile", profile) }
    private val state get() = profile.state.value
    private val shown get() = state.activities.map { it.id }
    private val personId get() = state.person?.user?.id

    @After
    fun tearDown() {
        viewModels.clear()
        app.close()
    }

    private fun await(condition: () -> Boolean) {
        val until = System.nanoTime() + 10_000_000_000
        do {
            check(System.nanoTime() < until) { "Waited too long; requests: ${app.requests}" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        } while (!condition())
    }

    /** Waits for the server's answers. */
    private fun settle() = await { !state.loading && !state.loadingMore }

    private fun visit(id: String? = null) {
        profile.load(id)
        settle()
    }

    @Test
    fun `coming back shows new, edited and deleted activities as far down as was loaded`() {
        visit()
        profile.loadMore()
        settle()
        assertEquals(all.subList(1, 101).map { it.id }, shown)

        val edited = all[80].copy(name = "Edited")
        val kept = all.filter { it.id != all[70].id }
        app.activities = kept.map { if (it.id == edited.id) edited else it }
        profile.load(null)
        assertEquals("the log stays on screen while it loads", 100, shown.size)
        settle()

        assertEquals(kept.map { it.id }.take(100), shown)
        assertEquals("Edited", state.activities.single { it.id == edited.id }.name)
    }

    @Test
    fun `a visit after a failed one tries again, and a failed refresh keeps the log`() {
        app.down = true
        visit()
        assertNotNull(state.errorMessage)

        app.down = false
        visit()
        assertNull(state.errorMessage)
        assertEquals(50, shown.size)

        app.down = true
        visit()
        assertNotNull(state.errorMessage)
        assertEquals(50, shown.size)
    }

    @Test
    fun `signing in with another account shows that account`() {
        visit()
        assertEquals("user-1", personId)

        runBlocking { app.settings.setSession("token-2", "user-2", "user") }
        visit()
        assertEquals("user-2", personId)
    }

    @Test
    fun `a page still loading for one person is not added to another's log`() {
        visit()
        val otherOpen = CountDownLatch(1)
        app.beforeSending = { path -> if ("user-1/activities" in path) otherOpen.await(10, TimeUnit.SECONDS) }
        profile.loadMore()
        // Whole paths: the totals of the log are at /activities/totals.
        val log = "GET /api/v1/people/user-1/activities"
        await { app.paths(log).count { it == log } == 2 }
        visit("user-3")
        otherOpen.countDown()
        repeat(40) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }

        assertEquals("user-3", personId)
        assertEquals(50, shown.size)
    }
}
