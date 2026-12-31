package app.kondis.ui.detail

import android.app.Application
import androidx.lifecycle.ViewModelStore
import androidx.room.Room
import app.kondis.data.ActivityRepository
import app.kondis.data.ImageLoader
import app.kondis.data.local.ActivityDetailEntity
import app.kondis.data.local.ActivityEntity
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.RealtimeTestServer
import app.kondis.location.DeviceLocation
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityUpdate
import app.kondis.model.Comment
import app.kondis.model.CommentPage
import app.kondis.model.LikeState
import app.kondis.model.SocialUser
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import app.kondis.takeout.TakeoutDocuments
import app.kondis.video.ActivityVideoUploads
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** How an open activity keeps up with its server. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityDetailRealtimeTest {
    private val server = RealtimeTestServer()
    private val database = Room.inMemoryDatabaseBuilder(server.context, KondisDatabase::class.java).build()
    private val viewModels = ViewModelStore()

    /** The screen that shows the activity, while there is one. */
    private var screen: Job? = null

    /** The activity's name on the server, or null while the server answers nothing. */
    @Volatile
    private var name: String? = "old"

    /** The likes and comments on the server. The heart is the viewer's own. */
    @Volatile
    private var likeCount = 0

    @Volatile
    private var liked = false

    @Volatile
    private var comments = emptyList<Comment>()

    /** Whether the server says over the socket what the viewer's own requests changed. */
    @Volatile
    private var announces = true

    private val loads get() = server.count("GET /api/v1/activities/a")

    init {
        server.api = { method, path ->
            when ("$method $path") {
                "GET /api/v1/activities/a" -> {
                    name?.let(::activity)
                }

                "GET /api/v1/activities/a/comments" -> {
                    name?.let { server.json.encodeToString(CommentPage.serializer(), CommentPage(comments)) }
                }

                "POST /api/v1/activities/a/comments" -> {
                    val comment = Comment("c${comments.size}", "Nice", "", "", SocialUser("user-1", "A", "B"))
                    comments = comments + comment
                    if (announces) server.send("""{"type":"activity.comment.created","activity":{"id":"a"}}""")
                    server.json.encodeToString(Comment.serializer(), comment)
                }

                "PUT /api/v1/activities/a/like" -> {
                    if (!liked) likeCount++
                    liked = true
                    if (announces) server.send(likes(likeCount))
                    server.json.encodeToString(LikeState.serializer(), LikeState(true, likeCount))
                }

                else -> {
                    null
                }
            }
        }
    }

    private fun likes(count: Int) = """{"type":"activity.like.updated","activity":{"id":"a","likeCount":$count}}"""

    @After
    fun tearDown() {
        screen?.cancel()
        viewModels.clear()
        server.close()
        database.close()
    }

    private fun activity(name: String) =
        server.json.encodeToString(
            ActivityDetail.serializer(),
            ActivityDetail(
                id = "a",
                sport = "running",
                name = name,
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
                likeCount = likeCount,
                commentCount = comments.size,
                viewerLiked = liked,
            ),
        )

    private fun open(): ActivityDetailViewModel {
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
        return ActivityDetailViewModel(activities, server.events, strength, videos)
            .also { viewModels.put("activity", it) }
            .apply { load("a") }
            .also(::show)
    }

    /** Collects the state, as the screen does while it shows. */
    private fun show(activity: ActivityDetailViewModel) {
        screen = CoroutineScope(Dispatchers.Main.immediate).launch { activity.state.collect {} }
    }

    /** Leaves the screen, or puts the app in the background. The view model stays. */
    private fun hide() {
        screen?.cancel()
        server.settle()
    }

    @Test
    fun `an activity opened with the connection up loads once`() {
        val activity = open()
        server.await("the activity") {
            activity.state.value.activity
                ?.name == "old" && server.sockets.size == 1
        }
        server.settle()
        assertEquals(1, loads)
        assertEquals(1, server.count("GET /api/v1/activities/a/comments"))
    }

    @Test
    fun `a connection that comes late or comes back brings the activity up to date`() {
        server.down = true
        val activity = open()
        server.await("the activity") {
            activity.state.value.activity
                ?.name == "old"
        }
        server.settle(2_100)
        name = "edited"
        server.down = false
        server.await("the edit") {
            activity.state.value.activity
                ?.name == "edited"
        }

        name = "edited again"
        server.sockets.single().close(1001, "Restarting")
        server.await("the second edit") {
            activity.state.value.activity
                ?.name == "edited again"
        }
    }

    @Test
    fun `an activity counts as loading until the server has answered`() {
        val answer = CountDownLatch(1)
        val api = server.api
        server.api = { method, path ->
            if (path == "/api/v1/activities/a") answer.await(10, TimeUnit.SECONDS)
            api(method, path)
        }
        val activity = open()
        server.await("the request") { loads == 1 }
        server.settle()
        assertEquals(true, activity.state.value.loading)
        answer.countDown()
        server.await("the activity") { activity.state.value.activity != null && !activity.state.value.loading }
    }

    @Test
    fun `an activity that could not be loaded loads once the connection is back`() {
        server.down = true
        name = null
        val activity = open()
        server.await("the failure") { activity.state.value.errorMessage != null }
        name = "old"
        server.down = false
        server.await("the activity") {
            activity.state.value.activity
                ?.name == "old" && activity.state.value.errorMessage == null
        }
    }

    @Test
    fun `a failed refresh keeps the activity and the next event tries again`() {
        val activity = open()
        server.await("the activity") {
            activity.state.value.activity
                ?.name == "old" && server.sockets.size == 1
        }
        server.settle()
        name = null
        server.send(UPDATED)
        server.await("the failed refresh") { loads == 2 }
        server.settle()
        assertEquals(
            "old",
            activity.state.value.activity
                ?.name,
        )
        name = "edited"
        server.send(UPDATED)
        server.await("the edit") {
            activity.state.value.activity
                ?.name == "edited"
        }
    }

    @Test
    fun `the recorded track is null when it cannot be had, and the activity stays`() {
        val activity = opened()
        name = null
        assertNull(runBlocking { activity.recordedTrack() })
        assertEquals(1, loads)
        assertNotNull(activity.state.value.activity)
        assertNull(activity.state.value.errorMessage)
    }

    /** An activity on the screen that has loaded, with the requests for that forgotten. */
    private fun opened(): ActivityDetailViewModel {
        val activity = open()
        server.await("the activity") { activity.state.value.activity != null && server.sockets.size == 1 }
        server.settle()
        server.requests.clear()
        return activity
    }

    private fun ActivityDetailViewModel.heart() =
        state.value.activity
            ?.let { it.viewerLiked to it.likeCount }

    @Test
    fun `someone's like brings the count without a request and leaves the heart`() {
        val activity = opened()
        server.send(likes(5))
        server.await("the count") { activity.heart() == false to 5 }
        activity.setLiked(true)
        server.await("the like") { activity.heart() == true to 1 }
        server.send(likes(2))
        server.await("the other like") { activity.heart() == true to 2 }
        server.settle()
        assertEquals(listOf("PUT /api/v1/activities/a/like"), server.requests)
    }

    @Test
    fun `a like event without a count reloads the activity`() {
        val activity = opened()
        likeCount = 4
        server.send("""{"type":"activity.like.updated","activity":{"id":"a"}}""")
        server.await("the count") { activity.heart() == false to 4 }
        server.settle()
        assertEquals(listOf("GET /api/v1/activities/a"), server.requests)
    }

    @Test
    fun `a like answered while the activity reloads stays`() {
        val activity = opened()
        val answers = server.api
        val hold = CountDownLatch(1)
        server.api = { method, path ->
            answers(method, path).also { if (path == "/api/v1/activities/a") hold.await(20, TimeUnit.SECONDS) }
        }
        activity.refresh()
        server.await("the reload") { loads == 1 }
        activity.setLiked(true)
        server.await("the like") { activity.heart() == true to 1 }
        hold.countDown()
        server.await("the end of the reload") { !activity.state.value.loading }
        server.settle()
        assertEquals(true to 1, activity.heart())
        assertEquals(1, loads)
    }

    @Test
    fun `an own comment shows once and reloads the activity once`() {
        val activity = opened()
        activity.addComment("Nice")
        server.await("the comment") {
            activity.state.value.comments.size == 1 && !activity.state.value.commenting
        }
        server.settle()
        assertEquals(comments, activity.state.value.comments)
        assertEquals(
            1,
            activity.state.value.activity
                ?.commentCount,
        )
        assertEquals(
            listOf(
                "GET /api/v1/activities/a",
                "GET /api/v1/activities/a/comments",
                "POST /api/v1/activities/a/comments",
            ),
            server.requests.sorted(),
        )
    }

    @Test
    fun `an own comment shows and counts without its event`() {
        announces = false
        val activity = opened()
        repeat(2) { sent ->
            activity.addComment("Nice")
            server.await("the comment") {
                activity.state.value.comments == comments &&
                    activity.state.value.activity
                        ?.commentCount == sent + 1
            }
        }
        server.settle()
        assertEquals(List(2) { "POST /api/v1/activities/a/comments" }, server.requests)
    }

    @Test
    fun `a comment that was not posted says so and does not count as posted`() {
        val activity = opened()
        val answers = server.api
        server.api = { method, path -> if (method == "POST") null else answers(method, path) }
        activity.addComment("Nice")
        server.await("the failure") { activity.state.value.commentError != null }
        assertEquals(
            "could_not_post_comment",
            activity.state.value.commentError
                ?.key,
        )
        assertEquals(0, activity.state.value.commentsPosted)

        server.api = answers
        activity.addComment("Nice")
        server.await("the comment") { activity.state.value.commentsPosted == 1 }
        assertNull(activity.state.value.commentError)
    }

    @Test
    fun `an edit that was not saved says so and does not count as saved`() {
        val activity = opened()
        activity.update(ActivityUpdate(name = "edited"))
        server.await("the failure") { activity.state.value.mutationError != null }
        assertEquals(
            "could_not_save_activity",
            activity.state.value.mutationError
                ?.key,
        )
        assertEquals(0, activity.state.value.saves)
    }

    @Test
    fun `another activity does not show the comments of the one before`() {
        comments = listOf(Comment("c0", "Nice", "", "", SocialUser("user-2", "C", "D")))
        val activity = opened()
        server.await("the comment") { activity.state.value.comments == comments }

        // Its comments cannot be loaded.
        activity.load("b")
        assertEquals(emptyList<Comment>(), activity.state.value.comments)
        server.await("the failure") { activity.state.value.commentError != null }

        val answers = server.api
        val hold = CountDownLatch(1)
        server.api = { method, path ->
            answers(method, path).also { if (path == "/api/v1/activities/a/comments") hold.await(20, TimeUnit.SECONDS) }
        }
        val asked = server.count(COMMENTS)
        activity.load("a")
        server.await("the late answer") { server.count(COMMENTS) > asked }
        activity.load("b")
        hold.countDown()
        server.settle()
        assertEquals(emptyList<Comment>(), activity.state.value.comments)
    }

    @Test
    fun `a workout that is uploaded while it is open gets its comments`() {
        val dao = database.activityDao()
        val detail = { id: String -> ActivityDetailEntity(server.accountKey, id, activity("old"), 0) }
        val card = { id: String -> ActivityEntity(server.accountKey, id, "", "", "", isLocal = false) }
        runBlocking {
            val payload = activity("old").replace("\"id\":\"a\"", "\"id\":\"local-1\"")
            dao.upsertDetail(detail("local-1").copy(payload = payload))
        }
        comments = listOf(Comment("c0", "Nice", "", "", SocialUser("user-2", "C", "D")))
        val activity = open()
        activity.load("local-1")
        server.await("the workout") {
            activity.state.value.activity
                ?.id == "local-1"
        }
        runBlocking { dao.replaceQueuedWorkout(server.accountKey, "local-1", card("a"), detail("a")) }

        server.await("the comment") { activity.state.value.comments == comments }
    }

    @Test
    fun `a hidden activity reloads once it shows again, not when the connection comes back`() {
        val activity = opened()
        hide()
        server.settle(2_100)
        name = "edited"
        server.sockets.single().close(1001, "Restarting")
        server.await("the new connection") { server.count(TICKET) == 1 && server.sockets.size == 1 }
        server.send(UPDATED)
        server.settle()
        assertEquals(listOf(TICKET), server.requests)

        show(activity)
        server.await("the edit") {
            activity.state.value.activity
                ?.name == "edited"
        }
        server.settle()
        assertEquals(listOf(DETAIL, COMMENTS), server.requests - TICKET)

        hide()
        show(activity)
        server.settle()
        assertEquals(1, loads)
    }

    @Test
    fun `a hidden activity reloads its comments only when they changed`() {
        val activity = opened()
        hide()
        server.send(UPDATED)
        server.send(UPDATED)
        server.settle()
        show(activity)
        server.await("the reload") { loads == 1 }
        server.settle()
        assertEquals(listOf(DETAIL), server.requests)

        hide()
        comments = listOf(Comment("c0", "Nice", "", "", SocialUser("user-2", "C", "D")))
        server.send(COMMENTED)
        server.send(UPDATED)
        server.settle()
        assertEquals(listOf(DETAIL), server.requests)
        show(activity)
        server.await("the comment") { activity.state.value.comments == comments }
        server.settle()
        assertEquals(listOf(DETAIL, DETAIL, COMMENTS), server.requests)
    }

    @Test
    fun `a like while the activity is hidden is counted at once without a request`() {
        val activity = opened()
        hide()
        server.send(likes(5))
        server.await("the count") { activity.heart() == false to 5 }
        val cached = runBlocking { database.activityDao().detail(server.accountKey, "a") }
        assertEquals(5, server.json.decodeFromString(ActivityDetail.serializer(), cached!!.payload).likeCount)
        show(activity)
        server.settle()
        assertEquals(emptyList<String>(), server.requests)
        assertEquals(false to 5, activity.heart())
    }

    @Test
    fun `events during a reload bring one more reload`() {
        val activity = opened()
        val answers = server.api
        val hold = CountDownLatch(1)
        server.api = { method, path ->
            answers(method, path).also { if (path == "/api/v1/activities/a") hold.await(20, TimeUnit.SECONDS) }
        }
        server.send(UPDATED)
        server.await("the reload") { loads == 1 }
        name = "edited"
        server.send(COMMENTED)
        repeat(5) { server.send(UPDATED) }
        server.settle()
        assertEquals(1, loads)
        hold.countDown()
        server.await("the edit") {
            activity.state.value.activity
                ?.name == "edited"
        }
        server.settle()
        assertEquals(listOf(DETAIL, DETAIL, COMMENTS), server.requests)
    }

    private companion object {
        const val TICKET = "POST /api/v1/auth/activity-events-ticket"
        const val DETAIL = "GET /api/v1/activities/a"
        const val COMMENTS = "GET /api/v1/activities/a/comments"
        const val COMMENTED = """{"type":"activity.comment.created","activity":{"id":"a"}}"""
        const val UPDATED = """{"type":"activity.updated","activity":{"id":"a"}}"""
    }
}
