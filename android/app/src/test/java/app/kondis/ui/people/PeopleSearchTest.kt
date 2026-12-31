package app.kondis.ui.people

import android.app.Application
import androidx.lifecycle.ViewModelStore
import app.kondis.data.SocialRepository
import app.kondis.data.remote.RealtimeTestServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** The results of a search for people belong to what was typed last, and to who typed it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class PeopleSearchTest {
    private val server = RealtimeTestServer()
    private val viewModels = ViewModelStore()
    private val background = CoroutineScope(Dispatchers.IO)
    private val people =
        PeopleViewModel(SocialRepository(server.apiFactory, server.settings)).also { viewModels.put("people", it) }

    /** Who the server finds. */
    @Volatile
    private var found = "anna"

    /** The server's next answer waits for this. */
    @Volatile
    private var gate = CountDownLatch(0)

    init {
        server.api = { method, _ ->
            val answer = found
            val held = gate
            held.await(20, TimeUnit.SECONDS)
            if (method == "GET") "[${person(answer)}]" else "{}"
        }
    }

    @After
    fun tearDown() {
        gate.countDown()
        background.cancel()
        viewModels.clear()
        server.close()
    }

    private fun person(id: String) =
        """{"user":{"id":"$id","firstName":"$id","lastName":"L"},"relation":{"following":false,""" +
            """"incomingRequest":false,"outgoingRequest":false,"blockedByViewer":false,"blockedViewer":false}}"""

    private fun shown() =
        people.state.value.people
            .map { it.user.id }

    private fun search(name: String) {
        found = name
        people.setQuery(name)
        server.await("the results") { shown() == listOf(name) }
    }

    @Test
    fun `the answer to a follow does not bring back an old search`() {
        search("anna")
        server.requests.clear()
        val late = CountDownLatch(1)
        gate = late
        people.toggleFollow(
            people.state.value.people
                .single(),
        )
        server.await("the follow") { server.requests.isNotEmpty() }
        gate = CountDownLatch(0)
        search("bo")
        found = "anna"
        late.countDown()
        server.settle()
        assertEquals("bo", people.state.value.query)
        assertEquals(listOf("bo"), shown())
    }

    @Test
    fun `a follow shows in the search it was made from`() {
        search("anna")
        found = "anna again"
        people.toggleFollow(
            people.state.value.people
                .single(),
        )
        server.await("the results") { shown() == listOf("anna again") }
    }

    @Test
    fun `another account does not see the last one's search`() {
        search("anna")
        val signIn = background.launch { server.settings.setSession(server.token, "user-2", "user") }
        server.await("the sign-in") { signIn.isCompleted }
        server.await("the search to go") { people.state.value == PeopleUiState() }
    }
}
