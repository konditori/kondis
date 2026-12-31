package app.kondis.ui.detail

import android.app.Application
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import app.kondis.model.ActivityDetail
import app.kondis.model.Comment
import app.kondis.model.CommentPage
import app.kondis.model.SocialUser
import app.kondis.model.UnitSystem
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import app.kondis.takeout.TakeoutDocuments
import app.kondis.ui.theme.KondisTheme
import app.kondis.video.ActivityVideoUploads
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.HttpUrl
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** An activity with more comments than the server sends at once, from the screen down to the server. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-xxhdpi", application = Application::class)
class CommentPagesTest {
    @get:Rule
    val compose = createComposeRule()

    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val viewModels = ViewModelStore()
    private val background = CoroutineScope(Dispatchers.IO)
    private val page by lazy {
        val activities =
            ActivityRepository(
                server.context,
                database.activityDao(),
                server.apiFactory,
                server.settings,
                server.json,
                ImageLoader(server.context, server.apiFactory, server.settings),
            )
        val strength =
            StrengthRepository(
                database,
                server.apiFactory,
                server.settings,
                StrengthNotifications(server.context),
                DeviceLocation(server.context),
                server.context,
            )
        val videos =
            ActivityVideoUploads(server.settings, server.apiFactory, TakeoutDocuments(server.context), activities)
        ActivityDetailViewModel(activities, server.events, strength, videos)
            .also { viewModels.put("page", it) }
            .also { screen.launch { it.state.collect {} } }
    }

    /** Each activity's comments on the server, oldest first. */
    private val comments = ConcurrentHashMap<String, List<Comment>>()

    /** The comments asked for, as the activity and the query. */
    private val asked = CopyOnWriteArrayList<String>()

    /** The pages the server holds back, by the cursor they follow. */
    private val held = ConcurrentHashMap<String, CountDownLatch>()

    /** Answers no request for comments. */
    @Volatile
    private var down = false

    private val shown get() = page.state.value.comments
    private val more get() = page.state.value.commentsCursor != null

    /** Collects the state, as the screen that shows the activity does. */
    private val screen = CoroutineScope(Dispatchers.Main.immediate)

    init {
        server.answers = { answer(it.method, it.url) }
    }

    @After
    fun tearDown() {
        held.values.forEach { it.countDown() }
        background.cancel()
        screen.cancel()
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun answer(
        method: String,
        url: HttpUrl,
    ): String? {
        val id = url.pathSegments.getOrNull(3)?.takeIf(comments::containsKey) ?: return null
        val isComments = url.pathSegments.last() == "comments"
        return when {
            !isComments -> server.json.encodeToString(ActivityDetail.serializer(), activity(id))
            down -> null.also { if (method == "GET") asked += "$id ${url.query}" }
            method == "POST" -> server.json.encodeToString(Comment.serializer(), post(id))
            else -> commentsAfter(id, url)
        }
    }

    /** As the server's `listComments`: a cursor that is not there, as after it is deleted, begins at the start. */
    private fun commentsAfter(
        id: String,
        url: HttpUrl,
    ): String {
        asked += "$id ${url.query}"
        val cursor = url.queryParameter("cursor")
        val all = comments.getValue(id)
        val rest = all.drop(all.indexOfFirst { it.id == cursor } + 1)
        val sent = rest.take(url.queryParameter("limit")!!.toInt())
        val page = CommentPage(sent, sent.last().id.takeIf { rest.size > sent.size })
        cursor?.let { held[it] }?.await(20, TimeUnit.SECONDS)
        return server.json.encodeToString(CommentPage.serializer(), page)
    }

    private fun comment(
        id: String,
        number: Int,
    ) = Comment("$id-$number", "Comment $number on $id", "", "", SocialUser("user-2", "C", "D"))

    private fun post(id: String): Comment =
        comment(id, comments.getValue(id).size + 1).also { comments[id] = comments.getValue(id) + it }

    private fun delete(comment: String) {
        comments["a"] = comments.getValue("a").filter { it.id != comment }
    }

    private fun activity(id: String) =
        ActivityDetail(
            id = id,
            sport = "run",
            name = "Activity $id",
            description = null,
            excludeFromRankings = false,
            startedAt = "2026-12-20T10:00:00Z",
            timezoneOffsetMinutes = 60,
            metrics = null,
            createdAt = "2026-12-20T11:00:00Z",
            updatedAt = "2026-12-20T11:00:00Z",
            track = null,
            analysis = null,
            bestEfforts = null,
            matchedRouteCount = null,
            commentCount = comments.getValue(id).size,
        )

    private fun answerActivity(
        id: String,
        count: Int,
    ) {
        comments[id] = List(count) { comment(id, it + 1) }
    }

    /** Opens the activity as its own page does, with the socket up. */
    private fun open(
        count: Int,
        id: String = "a",
    ) {
        answerActivity(id, count)
        page.load(id)
        server.await("the comments") {
            page.state.value.activity
                ?.id == id && shown.isNotEmpty() && server.sockets.size == 1
        }
        server.settle()
    }

    private fun loadMore() {
        val before = asked.size
        page.loadMoreComments()
        server.await("the next page") { asked.size > before && !page.state.value.loadingMoreComments }
        assertFalse(page.state.value.moreCommentsFailed)
    }

    /** Holds back the page after [cursor], and asks for it. */
    private fun loadMoreSlowly(cursor: String): CountDownLatch {
        val latch = CountDownLatch(1)
        held[cursor] = latch
        page.loadMoreComments()
        server.await("the request") { asked.last() == after(cursor) }
        return latch
    }

    private fun release(latch: CountDownLatch) {
        held.clear()
        latch.countDown()
        server.settle()
    }

    private fun changed(what: String) = server.send("""{"type":"activity.comment.$what","activity":{"id":"a"}}""")

    private fun assertAllShown() {
        assertEquals(comments.getValue("a"), shown)
        assertFalse(more)
    }

    // The screen

    private fun openDiscussion(count: Int) {
        open(count)
        compose.setContent { KondisTheme { ActivityDiscussionRoute("a", UnitSystem.Metric, {}, page) } }
        rest()
    }

    private fun awaitOnScreen(
        what: String,
        condition: () -> Boolean,
    ) = server.await(what) {
        compose.waitForIdle()
        condition()
    }

    /** Lets everything the screen starts by itself happen. */
    private fun rest() =
        repeat(20) {
            server.settle(QUIET_MILLIS)
            compose.mainClock.advanceTimeBy(QUIET_MILLIS)
            compose.waitForIdle()
        }

    private val list get() = compose.onNode(hasScrollToIndexAction())

    private fun scrollTo(comment: Int) = list.performScrollToIndex(comment + 1)

    @Test
    fun `opening an activity and its comments asks for the first page only`() {
        openDiscussion(170)
        assertEquals(listOf(FIRST), asked)
        assertEquals(50, shown.size)
        assertTrue(more)

        // Reading on, but not near the last one here.
        scrollTo(25)
        rest()
        assertEquals(listOf(FIRST), asked)
    }

    @Test
    fun `comments that come while their screen is open bring no page after the first`() {
        answerActivity("a", 170)
        compose.setContent { KondisTheme { ActivityDiscussionRoute("a", UnitSystem.Metric, {}, page) } }
        awaitOnScreen("the comments") { shown.isNotEmpty() }
        rest()
        assertEquals(listOf(FIRST), asked)
        assertEquals(50, shown.size)
    }

    @Test
    fun `scrolling shows every comment once, a page at a time`() {
        for (count in listOf(50, 51, 170)) {
            asked.clear()
            if (count == 50) openDiscussion(count) else reopen(count)
            while (shown.size < count) {
                val before = shown.size
                scrollTo(before)
                awaitOnScreen("the next page") { shown.size > before }
                rest()
                assertEquals("no page beyond the next", minOf(before + 50, count), shown.size)
            }
            list.performScrollToNode(hasText("Comment $count on a"))
            rest()
            assertAllShown()
            assertEquals(count.toString(), (count + 49) / 50, asked.size)
        }
    }

    private fun reopen(count: Int) {
        answerActivity("b", 1)
        page.load("b")
        open(count)
        rest()
    }

    @Test
    fun `a page that fails says so and is asked for again by a tap, once`() {
        openDiscussion(170)
        down = true
        scrollTo(50)
        awaitOnScreen("the failure") { page.state.value.moreCommentsFailed }
        rest()
        assertEquals(listOf(FIRST, after("a-50")), asked)
        assertEquals(50, shown.size)
        assertNull(page.state.value.commentError)
        list.performScrollToNode(hasText(FAILED))

        down = false
        compose.onNodeWithText(FAILED).performClick()
        awaitOnScreen("the next page") { shown.size == 100 }
        rest()
        compose.onNodeWithText(FAILED).assertDoesNotExist()
        assertEquals(listOf(FIRST, after("a-50"), after("a-50")), asked)
    }

    @Test
    fun `an own comment comes last and in view, with those before it`() {
        openDiscussion(170)
        compose.onNodeWithText("Add a comment").performTextInput("Nice")
        compose.onNodeWithContentDescription("Post").performClick()
        awaitOnScreen("the comment") { shown.size == 171 }
        rest()
        assertAllShown()
        compose.onNodeWithText("Comment 171 on a").assertExists()

        compose.onNodeWithText("Add a comment").performTextInput("Nice")
        compose.onNodeWithContentDescription("Post").performClick()
        awaitOnScreen("the comment") { shown.size == 172 }
        rest()
        compose.onNodeWithText("Comment 172 on a").assertExists()
    }

    // The view model

    @Test
    fun `asking twice for a page brings it once`() {
        open(170)
        val late = loadMoreSlowly("a-50")
        page.loadMoreComments()
        server.settle()
        release(late)
        assertEquals(comments.getValue("a").take(100), shown)
        assertEquals(listOf(FIRST, after("a-50")), asked)
    }

    @Test
    fun `a comment added or deleted while a page loads leaves nothing out, twice or in the wrong place`() {
        for (what in listOf("created", "deleted")) {
            if (what == "created") open(100) else reopenQuietly(100)
            val late = loadMoreSlowly("a-50")
            if (what == "created") post("a") else delete("a-20")
            changed(what)
            server.await("the refresh") { asked.count { it == FIRST } == 2 && !page.state.value.commentsLoading }
            release(late)
            // The page that was on its way is asked for again by the screen.
            assertEquals(what, comments.getValue("a").take(50), shown)
            assertFalse(page.state.value.loadingMoreComments)
            while (more) loadMore()
            assertAllShown()
        }
    }

    private fun reopenQuietly(count: Int) {
        answerActivity("b", 1)
        page.load("b")
        asked.clear()
        open(count)
    }

    @Test
    fun `the next page comes also when the last comment here was deleted unnoticed`() {
        open(170)
        loadMore()
        delete("a-100")
        while (more) loadMore()
        assertEquals(comments.getValue("a"), shown.filter { it.id != "a-100" })
        page.refreshDiscussion()
        server.await("the refresh") { shown.size == 169 }
        assertAllShown()
    }

    @Test
    fun `a refresh keeps what was loaded, and all of it when all was loaded`() {
        open(170)
        loadMore()
        asked.clear()
        changed("updated")
        server.await("the refresh") { asked.size == 2 && !page.state.value.commentsLoading }
        server.settle()
        assertEquals(comments.getValue("a").take(100), shown)
        assertEquals(listOf(FIRST, after("a-50")), asked)

        while (more) loadMore()
        repeat(35) { post("a") }
        changed("created")
        server.await("the new comments") { shown.size == 205 }
        assertAllShown()
    }

    @Test
    fun `the comment after the fiftieth shows as it comes`() {
        open(50)
        assertFalse(more)
        post("a")
        changed("created")
        server.await("the new comment") { shown.size == 51 }
        assertAllShown()
    }

    @Test
    fun `a refresh that fails keeps the comments and where the next page begins`() {
        open(170)
        loadMore()
        down = true
        page.refreshDiscussion()
        server.await("the failure") { page.state.value.commentError != null }
        assertEquals(comments.getValue("a").take(100), shown)

        down = false
        while (more) loadMore()
        assertAllShown()
    }

    @Test
    fun `without a connection a stored activity asks for no page after the first`() {
        answerActivity("a", 170)
        down = true
        page.load("a")
        server.await("the failure") { page.state.value.commentError != null }
        compose.setContent { KondisTheme { ActivityDiscussionRoute("a", UnitSystem.Metric, {}, page) } }
        rest()
        assertEquals(listOf(FIRST), asked)
        assertFalse(page.state.value.moreCommentsFailed)

        down = false
        page.refreshDiscussion()
        awaitOnScreen("the comments") { shown.size == 50 }
    }

    @Test
    fun `an own comment that comes while a page loads is shown last`() {
        open(170)
        val late = loadMoreSlowly("a-50")
        page.addComment("Nice")
        server.await("the comment") { page.state.value.commentsPosted == 1 }
        release(late)
        server.await("the comments") { shown.size == 171 }
        assertAllShown()
        assertFalse(page.state.value.loadingMoreComments)
    }

    @Test
    fun `a page that comes late does not show on another activity, or on the same one opened again`() {
        open(170)
        val late = loadMoreSlowly("a-50")
        open(60, id = "b")
        assertFalse(page.state.value.loadingMoreComments)
        page.load("a")
        server.await("the comments") { shown.firstOrNull()?.id == "a-1" }
        release(late)
        assertEquals(comments.getValue("a").take(50), shown)

        val later = loadMoreSlowly("a-50")
        page.load("b")
        server.await("the comments") { shown.firstOrNull()?.id == "b-1" }
        release(later)
        assertEquals(comments.getValue("b").take(50), shown)
        loadMore()
        assertEquals(comments.getValue("b"), shown)
    }

    @Test
    fun `another account does not get the last one's comments, or a page that comes late`() {
        open(170)
        loadMore()
        val late = loadMoreSlowly("a-100")
        val session = background.async { server.settings.setSession(server.token, "user-2", "user") }
        server.await("the other account") { session.isCompleted && shown.isEmpty() }
        assertFalse(more)
        release(late)
        assertEquals(emptyList<Comment>(), shown)
        assertFalse(page.state.value.loadingMoreComments)
    }

    private companion object {
        const val QUIET_MILLIS = 20L
        const val FIRST = "a limit=50"
        const val FAILED = "Could not load more. Try again"

        fun after(cursor: String) = "a cursor=$cursor&limit=50"
    }
}
