package app.kondis.ui.profile

import android.app.Application
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.SocialRepository
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.data.testActivity
import app.kondis.model.ActivityMonthTotal
import app.kondis.model.ActivityPage
import app.kondis.model.ActivityTotals
import app.kondis.model.PersonSearchResult
import app.kondis.model.ProfileRecords
import app.kondis.model.SocialRelation
import app.kondis.model.SocialUser
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** In what order a person's page asks for its parts, and what it shows when one is late or missing. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ProfileLoadingTest {
    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val viewModels = ViewModelStore()
    private val activities =
        ActivityRepository(
            server.context,
            database.activityDao(),
            server.apiFactory,
            server.settings,
            server.json,
            ImageLoader(server.context, server.apiFactory, server.settings),
        )
    private val profile =
        ProfileViewModel(SocialRepository(server.apiFactory, server.settings), activities)
            .also { viewModels.put("profile", it) }
    private val state get() = profile.state.value

    /** What is not answered before its latch opens, and what is answered with an error. */
    private val held = ConcurrentHashMap<String, CountDownLatch>()
    private val broken: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private var following = true

    init {
        server.api = { _, path ->
            val (id, part) = path.removePrefix("/api/v1/people/").split('/', limit = 2).let { it[0] to it.getOrNull(1) }
            val name = "$id ${part ?: "person"}"
            held[name]?.await(20, TimeUnit.SECONDS)
            if (name in broken) null else answer(id, part)
        }
    }

    private fun answer(
        id: String,
        part: String?,
    ): String {
        val json = server.json
        return when (part) {
            "activities" -> {
                val page = ActivityPage(List(2) { testActivity(it).copy(id = "$id-$it") }, null, 2)
                json.encodeToString(ActivityPage.serializer(), page)
            }

            "activities/totals" -> {
                val month = ActivityMonthTotal("2026-12", "run", 2, 10.0, 60, 0.0)
                json.encodeToString(ActivityTotals.serializer(), ActivityTotals(listOf(month)))
            }

            "records" -> {
                json.encodeToString(ProfileRecords.serializer(), ProfileRecords())
            }

            else -> {
                val relation = SocialRelation(following, false, false, false, false)
                val person = PersonSearchResult(SocialUser(id, "Test", id), relation)
                json.encodeToString(PersonSearchResult.serializer(), person)
            }
        }
    }

    @After
    fun tearDown() {
        held.values.forEach { it.countDown() }
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun hold(vararg names: String) = names.forEach { held[it] = CountDownLatch(1) }

    private fun release(name: String) = held.remove(name)!!.countDown()

    private fun loaded(id: String? = null) {
        profile.load(id)
        server.await("the page") { !state.loading }
    }

    private fun shown() = state.activities.map { it.id }

    @Test
    fun `your own log shows while the records and totals are on their way`() {
        hold("user-1 records", "user-1 activities/totals")
        profile.load(null)
        server.await("the log") { state.person != null && state.activities.isNotEmpty() }
        assertEquals(listOf("user-1-0", "user-1-1"), shown())
        assertTrue(state.own && state.canView && state.loading)
        assertNull(state.records)

        release("user-1 records")
        server.await("the records") { state.records != null }
        assertTrue(state.loading)
        release("user-1 activities/totals")
        server.await("the end") { !state.loading }
        assertEquals(1, state.totals.size)
        assertEquals(4, server.requests.size)
    }

    @Test
    fun `your own log is asked for without waiting for who you are`() {
        hold("user-1 person")
        profile.load(null)
        server.await("the log") { state.activities.isNotEmpty() }
        assertNull(state.person)
        release("user-1 person")
        server.await("the page") { !state.loading }
        assertEquals("user-1", state.person?.user?.id)
        assertTrue(state.own)
    }

    @Test
    fun `nothing of someone else is asked for before the server says who they are`() {
        hold("user-2 person")
        profile.load("user-2")
        server.settle()
        assertEquals(listOf("GET /api/v1/people/user-2"), server.requests)
        release("user-2 person")
        server.await("the page") { !state.loading }
        assertEquals(listOf("user-2-0", "user-2-1"), shown())
        assertFalse(state.own)
        assertNotNull(state.records)

        // Unfollowed on another device: what was shown goes, and is not asked for again.
        following = false
        server.requests.clear()
        loaded("user-2")
        assertEquals(listOf("GET /api/v1/people/user-2"), server.requests)
        assertEquals(emptyList<String>(), shown())
        assertNull(state.records)
        assertTrue(state.totals.isEmpty())
    }

    @Test
    fun `a part that fails leaves the others`() {
        broken += "user-1 records"
        loaded()
        assertEquals(2, shown().size)
        assertEquals(1, state.totals.size)
        assertNull(state.records)
        assertNull(state.errorMessage)

        broken.clear()
        loaded()
        assertNotNull(state.records)

        // The log and the person say so when they fail, and what was there stays.
        for (part in listOf("activities", "person")) {
            broken += "user-1 $part"
            loaded()
            assertNotNull(part, state.errorMessage)
            assertEquals(2, shown().size)
            assertNotNull(state.person)
            assertNotNull(state.records)
            broken.clear()
            loaded()
            assertNull(part, state.errorMessage)
        }
    }

    @Test
    fun `without the person there is an error and no more of the log is asked for`() {
        broken += "user-1 person"
        loaded()
        assertNull(state.person)
        assertNotNull(state.errorMessage)
        server.requests.clear()
        profile.loadMore()
        server.settle()
        assertEquals(emptyList<String>(), server.requests)
    }

    @Test
    fun `another account shows nothing of the one before it`() {
        hold("user-1 person", "user-1 records")
        profile.load(null)
        server.await("the first log") { state.activities.isNotEmpty() }
        runBlocking { server.settings.setSession(server.token, "user-3", "user") }
        hold("user-3 activities")
        profile.load(null)
        server.await("the new account") { state.person?.user?.id == "user-3" }
        assertEquals(emptyList<String>(), shown())
        release("user-1 person")
        release("user-1 records")
        release("user-3 activities")
        server.await("the page") { !state.loading }
        server.settle()
        assertEquals(listOf("user-3-0", "user-3-1"), shown())
        assertEquals("user-3", state.person?.user?.id)
    }
}
