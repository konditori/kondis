package app.kondis.data

import android.app.Application
import app.kondis.data.local.ActivityDao
import app.kondis.data.local.ActivityDetailEntity
import app.kondis.data.local.CACHED_DETAILS
import app.kondis.data.local.QueuedWorkoutEntity
import app.kondis.model.Activity
import app.kondis.model.ActivityDetail
import app.kondis.model.ActivityImage
import app.kondis.model.Coordinates
import app.kondis.model.SocialUser
import app.kondis.model.Track
import app.kondis.strength.StrengthCache
import app.kondis.strength.StrengthCatalog
import app.kondis.strength.StrengthExercise
import app.kondis.strength.StrengthSummary
import app.kondis.strength.strengthJson
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException

/** What the phone keeps of the server's activities, and what it asks the server for. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ActivityCacheTest {
    private val app = CacheTestApp()

    @After
    fun tearDown() = app.close()

    private fun detailOf(
        activity: Activity,
        track: Track?,
    ) = ActivityDetail(
        id = activity.id,
        sport = activity.sport,
        name = activity.name,
        description = activity.description,
        excludeFromRankings = false,
        startedAt = activity.startedAt,
        timezoneOffsetMinutes = activity.timezoneOffsetMinutes,
        metrics = activity.metrics,
        createdAt = activity.createdAt,
        updatedAt = activity.updatedAt,
        track = track,
        analysis = null,
        bestEfforts = null,
        matchedRouteCount = null,
    )

    /** A route of 100 points, and the feed's version of it with every eleventh. */
    private val route = testTrack(100)
    private val simplified = Track(route.type, route.coordinates.filterIndexed { index, _ -> index % 11 == 0 })

    private suspend fun feed(
        search: String = "",
        limit: Int = 40,
    ) = app.repository.activities(search, MutableStateFlow(limit)).first()

    @Test
    fun `an activity that did not change stays the same object when the feed is stored again`() =
        runBlocking {
            app.activities = List(3) { testActivity(it) }
            app.repository.refresh()
            val limit = MutableStateFlow(40)
            val seen = mutableListOf<CachedActivities>()
            app.repository.activities("", limit).first { emission ->
                seen += emission
                if (seen.size == 1) {
                    app.activities =
                        app.activities.mapIndexed { index, it -> if (index == 1) it.copy(name = "New name") else it }
                    app.repository.refresh()
                }
                emission.activities.getOrNull(1)?.name == "New name"
            }
            val before = seen.first().activities
            val after = seen.last().activities
            assertSame(before[0], after[0])
            assertNotSame(before[1], after[1])
            assertSame(before[2], after[2])
        }

    @Test
    fun `the feed says whether the cache holds more than it shows`() =
        runBlocking {
            app.activities = List(30) { testActivity(it) }
            app.repository.loadMore(app.repository.refresh()!!.nextCursor!!)

            assertEquals(app.activities.take(29) to true, feed(limit = 29).let { it.activities to it.more })
            assertEquals(app.activities to false, feed(limit = 30).let { it.activities to it.more })
        }

    @Test
    fun `a search finds an activity by its tag, as on the server`() =
        runBlocking {
            app.activities = listOf(testActivity(0), testActivity(1).copy(tags = listOf("commute")))
            app.repository.refresh("commute")
            assertEquals(listOf("activity-0001"), feed("Commute").activities.map { it.id })
        }

    @Test
    fun `a like changes both cached copies without downloading the activity`() =
        runBlocking {
            val activity = testActivity(0).copy(track = simplified)
            app.activities = listOf(activity)
            app.detail = detailOf(activity, route)
            app.repository.refresh()
            app.repository.refreshDetail(activity.id)
            app.requests.clear()

            app.repository.setLiked(activity.id, true)
            assertEquals(listOf("PUT /api/v1/activities/${activity.id}/like"), app.paths("PUT") + app.paths("GET"))
            assertEquals(listOf(activity.copy(viewerLiked = true, likeCount = 7)), feed().activities)
            assertEquals(
                detailOf(activity, route).copy(viewerLiked = true, likeCount = 7),
                app.repository.detail(activity.id).first(),
            )

            app.repository.setLiked(activity.id, false)
            assertEquals(listOf(activity.copy(viewerLiked = false, likeCount = 6)), feed().activities)
        }

    @Test
    fun `a like keeps a detail that was stored while it was being applied`() =
        runBlocking {
            val activity = testActivity(0)
            app.detail = detailOf(activity, route)
            app.repository.refreshDetail(activity.id)
            val renamed = detailOf(activity, route).copy(name = "Renamed")
            val busy =
                object : ActivityDao by app.dao {
                    override suspend fun detail(
                        accountKey: String,
                        id: String,
                    ) = app.dao.detail(accountKey, id).also {
                        if (app.detail != renamed) {
                            app.detail = renamed
                            app.repository.refreshDetail(id)
                        }
                    }
                }
            app.newRepository(busy).setLiked(activity.id, true)
            assertEquals(
                renamed.copy(viewerLiked = true, likeCount = 7),
                app.repository.detail(activity.id).first(),
            )
        }

    @Test
    fun `a like keeps a feed that was stored while it was being applied`() =
        runBlocking {
            val activity = testActivity(0)
            app.activities = listOf(activity)
            app.repository.refresh()
            val renamed = activity.copy(name = "Renamed")
            val busy =
                object : ActivityDao by app.dao {
                    override suspend fun activity(
                        accountKey: String,
                        id: String,
                    ) = app.dao.activity(accountKey, id).also {
                        if (app.activities != listOf(renamed) && app.paths("PUT").isNotEmpty()) {
                            app.activities = listOf(renamed)
                            app.repository.refresh()
                        }
                    }
                }
            app.newRepository(busy).setLiked(activity.id, true)
            assertEquals(listOf(renamed.copy(viewerLiked = true, likeCount = 7)), feed().activities)
        }

    @Test
    fun `an answer from before a like does not undo it`() =
        runBlocking {
            val activity = testActivity(0)
            app.activities = listOf(activity, testActivity(1))
            app.detail = detailOf(activity, route)
            app.repository.refresh()
            app.repository.refreshDetail(activity.id)

            suspend fun likes(): List<Pair<Boolean, Int>?> {
                val card = feed().activities.first()
                val detail = app.repository.detail(activity.id).first()
                return listOf(card.viewerLiked to card.likeCount, detail?.let { it.viewerLiked to it.likeCount })
            }

            // The server makes its answer, then the like is answered, and only then does the first answer arrive.
            app.beforeSending = { path ->
                if (!path.endsWith("/like")) runBlocking { app.repository.setLiked(activity.id, true) }
            }
            app.repository.refreshDetail(activity.id)
            assertEquals(listOf(true to 7, true to 7), likes())
            app.repository.refresh()
            assertEquals(listOf(true to 7, true to 7), likes())
            app.repository.refresh("Run")
            assertEquals(listOf(true to 7, true to 7), likes())
            app.repository.loadMore("0")
            assertEquals(listOf(true to 7, true to 7), likes())
            assertEquals(testActivity(1), feed().activities.last())

            // Someone else's like brings a count and leaves the heart as the server says.
            app.beforeSending = { runBlocking { app.repository.applyLikeCount(activity.id, 3) } }
            app.repository.refreshDetail(activity.id)
            assertEquals(listOf(false to 3, false to 3), likes())
            app.beforeSending = {}

            // What came before the request is in its answer.
            app.repository.refresh()
            app.repository.refreshDetail(activity.id)
            assertEquals(listOf(false to 0, false to 0), likes())
        }

    @Test
    fun `a like of an activity that is not cached stores nothing`() =
        runBlocking {
            app.repository.setLiked("elsewhere", true)
            assertNull(app.dao.activity(app.accountKey, "elsewhere"))
            assertNull(app.dao.detail(app.accountKey, "elsewhere"))
        }

    @Test
    fun `opening an activity keeps the feed's simplified track until the route changes`() =
        runBlocking {
            val activity = testActivity(0).copy(track = simplified, achievementCount = 3)
            app.activities = listOf(activity)
            app.repository.refresh()

            app.detail = detailOf(activity, route).copy(name = "Renamed")
            app.repository.refreshDetail(activity.id)
            assertEquals(listOf(activity.copy(name = "Renamed")), feed().activities)
            assertEquals(
                route,
                app.repository
                    .detail(activity.id)
                    .first()
                    ?.track,
            )

            val cropped = Track(route.type, route.coordinates.drop(10))
            app.detail = detailOf(activity, cropped)
            app.repository.refreshDetail(activity.id)
            assertEquals(cropped, feed().activities.single().track)
        }

    @Test
    fun `an activity without its detail keeps all the feed knows but the medals`() {
        val image = ActivityImage("i", caption = "Dawn")
        val full =
            testActivity(0, points = 3, images = listOf(image)).copy(
                description = "Text",
                excludeFromRankings = true,
                tags = listOf("commute"),
                userId = "user-2",
                athlete = SocialUser("user-2", "C", "D"),
                likeCount = 4,
                commentCount = 5,
                viewerLiked = true,
                strength = StrengthSummary(1_800, 7, reps = 35, volumeKg = 900.0, recordCount = 0),
                location = Coordinates(59.0, 18.0),
            )
        assertEquals(full, full.copy(achievementCount = 3).withoutDetail().summary())
        assertNull(full.withoutDetail().analysis)
    }

    @Test
    fun `an activity comes with its simplified track, and its map gets the recorded one`() =
        runBlocking {
            val activity = testActivity(0)
            app.detail = detailOf(activity, route)
            app.simplifiedTrack = simplified
            app.repository.refreshDetail(activity.id)
            assertEquals(simplified, cachedTrack(activity.id))

            assertEquals(route, app.repository.recordedTrack(activity.id))
            assertEquals(listOf("track=simplified&analysis=splits", "analysis=none"), app.detailQueries.toList())
            assertEquals(simplified, cachedTrack(activity.id))
        }

    @Test
    fun `an older server's activity has every point`() =
        runBlocking {
            val activity = testActivity(0)
            app.detail = detailOf(activity, route)
            app.repository.refreshDetail(activity.id)
            assertEquals(route, cachedTrack(activity.id))
            assertEquals(route, app.repository.recordedTrack(activity.id))
        }

    @Test
    fun `a connection that drops while an activity loads keeps what is cached`() =
        runBlocking {
            val activity = testActivity(0)
            app.detail = detailOf(activity, route)
            app.simplifiedTrack = simplified
            app.repository.refreshDetail(activity.id)
            app.breaksOff = true
            assertThrows(IOException::class.java) { runBlocking { app.repository.refreshDetail(activity.id) } }
            assertThrows(IOException::class.java) { runBlocking { app.repository.recordedTrack(activity.id) } }
            assertEquals(simplified, cachedTrack(activity.id))
        }

    /** An answer of the server, with everything it can say about the analysis, or only what the app asks for. */
    private fun answer(whole: Boolean): String {
        val points = if (whole) "[18.0,59.0],[18.05,59.05],[18.1,59.1]" else "[18.0,59.0],[18.1,59.1]"
        val profile = if (whole) """{"distance":0,"time":0,"altitude":3.5,"heartRate":150}""" else ""
        val timed = if (whole) """{"time":0,"coordinate":[18.0,59.0]}""" else ""
        return """
            {"id":"old","sport":"run","name":"Run","description":"Along the lake","excludeFromRankings":false,
            "tags":["commute"],"startedAt":"2026-12-01T06:00:00Z","timezoneOffsetMinutes":60,"metrics":null,
            "createdAt":"","updatedAt":"","track":{"type":"LineString","coordinates":[$points]},
            "analysis":{"splits":[{"distance":1000.0,"elapsedTime":300.0,"startTime":0.0,"endTime":300.0,
            "avgHr":150,"elevationChange":null}],"profile":[$profile],"route":[$timed]},
            "heatmapRoute":${if (whole) "[$timed]" else "null"},"bestEfforts":null,"matchedRouteCount":2,
            "location":{"latitude":59.0,"longitude":18.0}}
            """
    }

    @Test
    fun `the app sees no difference between the whole and the smaller answer but the track`() {
        val whole = app.json.decodeFromString<ActivityDetail>(answer(whole = true))
        val smaller = app.json.decodeFromString<ActivityDetail>(answer(whole = false))
        assertEquals(listOf(3, 2), listOf(whole, smaller).map { it.track?.coordinates?.size })
        assertEquals(whole.copy(track = null), smaller.copy(track = null))
        assertEquals(1, smaller.analysis?.splits?.size)
    }

    @Test
    fun `an activity cached by an earlier version still opens, and then takes the smaller answer`() =
        runBlocking {
            app.dao.upsertDetail(ActivityDetailEntity(app.accountKey, "old", answer(whole = true), 0))
            val before = app.repository.detail("old").first()!!
            assertEquals(3, before.track?.coordinates?.size)
            assertEquals(1, before.analysis?.splits?.size)

            app.detail = before
            app.simplifiedTrack = app.json.decodeFromString<ActivityDetail>(answer(whole = false)).track
            app.repository.refreshDetail("old")
            val after = app.repository.detail("old").first()!!
            assertEquals(2, after.track?.coordinates?.size)
            assertEquals(before.copy(track = null), after.copy(track = null))
        }

    private suspend fun cachedTrack(id: String) =
        app.repository
            .detail(id)
            .first()
            ?.track

    @Test
    fun `a simplified track has the same ends and only points of the full one, in order`() {
        assertTrue(simplified.simplifies(route))
        assertTrue(route.simplifies(route))
        assertFalse(route.simplifies(simplified))
        assertFalse(simplified.simplifies(Track(route.type, route.coordinates.dropLast(1))))
        val inside = simplified.coordinates.toMutableList()
        inside[4] = listOf(17.0, 58.0)
        assertFalse(Track(route.type, inside).simplifies(route))
        assertFalse(Track(route.type, emptyList()).simplifies(route))
    }

    @Test
    fun `only the details stored last are kept, and those of workouts still to be uploaded`() =
        runBlocking {
            val account = app.accountKey

            fun entity(
                id: String,
                accountKey: String = account,
            ) = ActivityDetailEntity(accountKey, id, "{}", 0)
            app.dao.upsertQueuedWorkout(QueuedWorkoutEntity(account, "local-1", "/run.gpx", "Run", ""))
            app.dao.upsertDetail(entity("local-1"))
            app.dao.upsertDetail(entity("other", "someone else"))
            repeat(CACHED_DETAILS) { app.dao.upsertDetail(entity("detail-$it")) }
            // Stored again, so the second is now the oldest.
            app.dao.upsertDetail(entity("detail-0"))
            app.dao.upsertDetail(entity("newest"))

            assertNull(app.dao.detail(account, "detail-1"))
            val kept = listOf("local-1", "newest", "detail-0") + (2 until CACHED_DETAILS).map { "detail-$it" }
            kept.forEach { assertNotNull(it, app.dao.detail(account, it)) }
            assertNotNull(app.dao.detail("someone else", "other"))
        }

    @Test
    fun `the exercise catalog is decoded once while it stays the same`() =
        runBlocking {
            val catalog = StrengthCatalog(exercises = listOf(StrengthExercise("x", "Squat", "barbell", "weight_reps")))
            val text = strengthJson.encodeToString(StrengthCatalog.serializer(), catalog)
            val dao = app.database.strengthDao()
            dao.save(StrengthCache(app.accountKey, null, text))
            val first = app.strength.observe(app.accountKey).first()
            assertEquals(catalog, first.catalog)
            assertSame(
                first.catalog,
                app.strength
                    .observe(app.accountKey)
                    .first()
                    .catalog,
            )

            dao.save(StrengthCache(app.accountKey, null, text.replace("Squat", "Deadlift")))
            assertEquals(
                "Deadlift",
                app.strength
                    .observe(app.accountKey)
                    .first()
                    .catalog.exercises
                    .single()
                    .name,
            )
        }
}
