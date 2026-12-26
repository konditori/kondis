package app.kondis.data

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import app.kondis.data.auth.DynamicClientRegistrar
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.local.ActivityDao
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.ActivityEventClient
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.di.AppModule
import app.kondis.location.DeviceLocation
import app.kondis.model.Activity
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityImage
import app.kondis.model.ActivityPage
import app.kondis.model.LikeState
import app.kondis.model.PersonSearchResult
import app.kondis.model.SocialRelation
import app.kondis.model.SocialUser
import app.kondis.model.Track
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import app.kondis.ui.feed.FeedViewModel
import app.kondis.ui.profile.ProfileViewModel
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import okhttp3.OkHttpClient
import okio.Buffer
import java.time.Instant
import java.util.Collections

/** The app's real cache, from the server's answers down to Room, signed in to a server that has [activities]. */
class CacheTestApp(
    var activities: List<Activity> = emptyList(),
) : AutoCloseable {
    val context: Application = ApplicationProvider.getApplicationContext()
    val json = AppModule.provideJson()
    val requests: MutableList<String> = Collections.synchronizedList(mutableListOf<String>())

    /** The images the server has, by path. */
    val imageFiles: MutableMap<String, ByteArray> = Collections.synchronizedMap(mutableMapOf<String, ByteArray>())
    var detail: ActivityDetail? = null

    /** The track the server sends for `track=simplified`, or null for a server too old to know that. */
    var simplifiedTrack: Track? = null

    /** What the activity was asked for with. */
    val detailQueries: MutableList<String?> = Collections.synchronizedList(mutableListOf<String?>())

    /** Breaks the connection halfway through an activity. */
    @Volatile
    var breaksOff = false

    /** The session each image was asked for with. */
    val tokens: MutableList<String?> = Collections.synchronizedList(mutableListOf<String?>())

    /** Runs once an answer is made and before it is sent, with its path. */
    @Volatile
    var beforeSending: (path: String) -> Unit = {}

    /** Answers every request with an error, as when the server is down. */
    @Volatile
    var down = false

    val server =
        MockWebServer().apply {
            dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest) =
                        answer(request).also { beforeSending(request.url.encodedPath) }
                }
            start()
        }
    val database =
        Room.inMemoryDatabaseBuilder(context, KondisDatabase::class.java).build()
    val dao = database.activityDao()
    val session = SecureSessionStore(context.also { FakeAndroidKeyStore.install() })
    val settings = SettingsRepository(context, session)
    private val client = OkHttpClient()
    private val auth = ExternalAuthManager(context, session, DynamicClientRegistrar(client, json))
    private val apiFactory = KondisApiFactory(client, json, auth)
    val images = newImageLoader()
    val repository = newRepository(dao)
    val strength =
        StrengthRepository(
            database,
            apiFactory,
            settings,
            StrengthNotifications(context),
            DeviceLocation(context),
            context,
        )
    val serverUrl = server.url("/").toString().trimEnd('/')
    val accountKey get() = "$serverUrl|user-1"

    init {
        runBlocking {
            settings.setServerUrl(serverUrl)
            settings.setSession("token-1", "user-1", "user")
        }
    }

    fun feedViewModel() =
        FeedViewModel(repository, strength, ActivityEventClient(apiFactory, settings, auth, client, json))

    fun profileViewModel() = ProfileViewModel(SocialRepository(apiFactory, settings), repository)

    fun newRepository(dao: ActivityDao) = ActivityRepository(context, dao, apiFactory, settings, json, images)

    fun newImageLoader() = ImageLoader(context, apiFactory, settings)

    fun paths(prefix: String) = synchronized(requests) { requests.filter { it.startsWith(prefix) } }

    override fun close() {
        server.close()
        database.close()
    }

    private fun answer(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath
        requests += "${request.method} $path"
        if (down) return MockResponse.Builder().code(503).build()
        imageFiles[path]?.let { bytes ->
            tokens += request.headers["X-Kondis-Authorization"]
            return MockResponse
                .Builder()
                .addHeader("Cache-Control", "private, max-age=31536000, immutable")
                .body(Buffer().write(bytes))
                .build()
        }
        if (path.matches(Regex("/api/v1/people/[^/]+"))) {
            val user = SocialUser(path.substringAfterLast('/'), "Test", "Person")
            val person = PersonSearchResult(user, SocialRelation(true, false, false, false, false))
            return ok(json.encodeToString(PersonSearchResult.serializer(), person))
        }
        if (path == "/api/v1/feed" || path.matches(Regex("/api/v1/people/[^/]+/activities"))) {
            val from = request.url.queryParameter("cursor")?.toInt() ?: 0
            val limit = request.url.queryParameter("limit")!!.toInt()
            val search = request.url.queryParameter("search").orEmpty()
            val found = activities.filter { search in it.name.orEmpty() || it.tags.any { tag -> search in tag } }
            val next = (from + limit).takeIf { it < found.size }?.toString()
            val page = ActivityPage(found.drop(from).take(limit), next, found.size)
            return ok(json.encodeToString(ActivityPage.serializer(), page))
        }
        if (path.endsWith("/like")) {
            val liked = request.method == "PUT"
            return ok(json.encodeToString(LikeState.serializer(), LikeState(liked, if (liked) 7 else 6)))
        }
        detail?.takeIf { path == "/api/v1/activities/${it.id}" }?.let {
            detailQueries += request.url.encodedQuery
            val simplified = simplifiedTrack.takeIf { request.url.queryParameter("track") == "simplified" }
            val body = json.encodeToString(ActivityDetail.serializer(), it.copy(track = simplified ?: it.track))
            if (!breaksOff) return ok(body)
            return MockResponse
                .Builder()
                .body(body)
                .onResponseBody(SocketEffect.CloseSocket())
                .build()
        }
        return MockResponse.Builder().code(404).build()
    }

    private fun ok(body: String) = MockResponse.Builder().body(body).build()
}

private val newest = Instant.parse("2026-12-01T06:00:00Z")

/** The [index]th newest activity, with a route of [points] points when given. */
fun testActivity(
    index: Int,
    points: Int = 0,
    images: List<ActivityImage> = emptyList(),
) = Activity(
    id = "activity-%04d".format(index),
    sport = "run",
    name = "Run $index",
    description = null,
    excludeFromRankings = false,
    startedAt = newest.minusSeconds(index * 86_400L).toString(),
    timezoneOffsetMinutes = 60,
    metrics = null,
    createdAt = newest.toString(),
    updatedAt = newest.toString(),
    track = testTrack(points).takeIf { points > 0 },
    images = images,
)

fun testTrack(points: Int) =
    Track(
        "LineString",
        List(points) { listOf(18.0 + it * 0.000123, 59.0 + (it % 97) * 0.000071) },
    )
