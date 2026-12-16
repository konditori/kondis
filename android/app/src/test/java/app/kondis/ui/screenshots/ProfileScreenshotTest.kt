package app.kondis.ui.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import app.kondis.model.Activity
import app.kondis.model.ActivityMetrics
import app.kondis.model.ActivityMonthTotal
import app.kondis.model.ActivityTotals
import app.kondis.model.PersonSearchResult
import app.kondis.model.ProfileExercise
import app.kondis.model.ProfileLift
import app.kondis.model.ProfileLiftMark
import app.kondis.model.ProfileRecord
import app.kondis.model.ProfileRecords
import app.kondis.model.SocialRelation
import app.kondis.model.SocialUser
import app.kondis.model.UnitSystem
import app.kondis.model.byMonth
import app.kondis.strength.StrengthSummary
import app.kondis.strength.StrengthTopSet
import app.kondis.ui.profile.ProfileScreen
import app.kondis.ui.profile.ProfileUiState
import app.kondis.ui.theme.Kondis
import app.kondis.ui.theme.KondisTheme
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.ZoneId

/**
 * Renders the profile, your own and someone else's, with runs, rides and strength workouts in one log. Run with
 * `./gradlew :app:recordRoborazziDebug --tests '*ProfileScreenshotTest*'`; images land in
 * app/build/outputs/roborazzi.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h1400dp-xxhdpi", application = Application::class)
class ProfileScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun ownLight() = capture("profile-own-light") { Profile(own) }

    @Test
    fun ownDark() = capture("profile-own-dark", dark = true) { Profile(own) }

    @Test
    fun ownImperialLight() = capture("profile-own-imperial-light") { Profile(own, UnitSystem.Imperial) }

    @Test
    fun ownWithoutRecordsLight() =
        capture("profile-own-no-records-light") { Profile(own.copy(records = ProfileRecords())) }

    @Test
    fun otherLight() = capture("profile-other-light") { Profile(other) }

    @Test
    fun otherDark() = capture("profile-other-dark", dark = true) { Profile(other) }

    @Test
    fun otherNotFollowingLight() =
        capture("profile-other-locked-light") {
            Profile(
                ProfileUiState(
                    person = person.copy(relation = relation.copy(following = false, outgoingRequest = true)),
                    loading = false,
                ),
            )
        }

    @Composable
    private fun Profile(
        state: ProfileUiState,
        units: UnitSystem = UnitSystem.Metric,
    ) = ProfileScreen(
        state = state,
        units = units,
        onBack = if (state.own) null else ({}),
        onActivityClick = {},
        onBestEfforts = {},
        onSettings = {},
        onLoadMore = {},
        onToggleFollow = {},
        onToggleBlock = {},
        zone = ZoneId.of("Europe/Stockholm"),
    )

    private fun capture(
        name: String,
        dark: Boolean = false,
        content: @Composable () -> Unit,
    ) {
        compose.setContent {
            KondisTheme(darkTheme = dark) {
                Box(Modifier.fillMaxSize().background(Kondis.colors.page)) { content() }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    private companion object {
        val relation =
            SocialRelation(
                following = true,
                incomingRequest = false,
                outgoingRequest = false,
                blockedByViewer = false,
                blockedViewer = false,
            )
        val person = PersonSearchResult(SocialUser("u1", "Alva", "Lind"), relation)

        fun endurance(
            id: String,
            sport: String,
            name: String?,
            startedAt: String,
            distance: Double,
            movingTime: Double,
            achievements: Int? = null,
        ) = Activity(
            id = id,
            sport = sport,
            name = name,
            description = null,
            excludeFromRankings = false,
            startedAt = startedAt,
            timezoneOffsetMinutes = 60,
            metrics =
                ActivityMetrics(
                    elapsedTime = movingTime + 60,
                    movingTime = movingTime,
                    distance = distance,
                    elevationGain = null,
                    elevationLoss = null,
                    avgSpeed = distance / movingTime,
                    maxSpeed = null,
                    avgHr = null,
                    maxHr = null,
                    avgCadence = null,
                    maxCadence = null,
                    avgPower = null,
                    maxPower = null,
                    normalizedPower = null,
                    calories = null,
                ),
            createdAt = startedAt,
            updatedAt = startedAt,
            achievementCount = achievements,
        )

        fun strength(
            id: String,
            name: String,
            startedAt: String,
            lifts: Int,
            sets: Int,
            volumeKg: Double,
            top: StrengthTopSet?,
            records: Int = 0,
        ) = Activity(
            id = id,
            sport = "weight_training",
            name = name,
            description = null,
            excludeFromRankings = false,
            startedAt = startedAt,
            timezoneOffsetMinutes = 60,
            metrics = null,
            createdAt = startedAt,
            updatedAt = startedAt,
            strength =
                StrengthSummary(
                    durationSeconds = 3_900,
                    workingSets = sets,
                    reps = sets * 6,
                    volumeKg = volumeKg,
                    recordCount = records,
                    topSets = listOfNotNull(top, top?.let { StrengthTopSet("Barbell row", 70.0, 8) }),
                    exerciseCount = lifts,
                ),
        )

        val activities =
            listOf(
                endurance("r1", "run", "Morning run", "2026-12-14T06:10:00Z", 10_200.0, 3_130.0, achievements = 2),
                strength(
                    "s1",
                    "Push day",
                    "2026-12-12T16:00:00Z",
                    6,
                    18,
                    8_437.5,
                    StrengthTopSet("Bench press", 100.0, 5),
                    1,
                ),
                endurance("b1", "ride", "Commute", "2026-12-11T07:30:00Z", 14_800.0, 2_282.0),
                endurance("w1", "walk", null, "2026-12-08T12:00:00Z", 4_100.0, 2_900.0),
                strength("s2", "Legs", "2026-12-03T17:00:00Z", 1, 1, 0.0, null),
                endurance("r2", "trail_run", "Hills after work", "2026-11-28T15:00:00Z", 8_600.0, 3_420.0),
                endurance(
                    "b2",
                    "ride",
                    "Långa rundan runt sjön med ett stopp för fika",
                    "2026-11-22T09:00:00Z",
                    112_400.0,
                    14_100.0,
                    1,
                ),
                strength(
                    "s3",
                    "Pull day",
                    "2026-11-20T16:30:00Z",
                    5,
                    15,
                    6_120.0,
                    StrengthTopSet("Deadlift", 160.0, 3),
                ),
            )

        val totals =
            ActivityTotals(
                listOf(
                    ActivityMonthTotal("2026-12", "run", 6, 52_300.0, 16_100, 0.0),
                    ActivityMonthTotal("2026-12", "ride", 5, 74_000.0, 11_400, 0.0),
                    ActivityMonthTotal("2026-12", "walk", 1, 4_100.0, 2_900, 0.0),
                    ActivityMonthTotal("2026-12", "weight_training", 2, 0.0, 7_800, 8_437.5),
                    ActivityMonthTotal("2026-11", "trail_run", 1, 8_600.0, 3_420, 0.0),
                    ActivityMonthTotal("2026-11", "ride", 1, 112_400.0, 14_100, 0.0),
                    ActivityMonthTotal("2026-11", "weight_training", 1, 0.0, 3_900, 6_120.0),
                ),
            ).byMonth()

        val records =
            ProfileRecords(
                run5k = ProfileRecord("r1", "Morning run", "2026-12-14T06:10:00Z", 1_334.0),
                longestRide = ProfileRecord("b2", "Långa rundan", "2026-11-22T09:00:00Z", 112_400.0),
                lifts =
                    listOf(
                        lift("Deadlift", 176.0),
                        lift("Squat", 142.5),
                        lift("Bench press", 112.5),
                    ),
            )

        fun lift(
            name: String,
            e1rm: Double,
        ) = ProfileLift(
            exercise = ProfileExercise(name.lowercase(), name),
            e1rm = ProfileLiftMark(e1rm, e1rm * 0.9, 4, "w", "2026-12-01T10:00:00Z"),
        )

        val own =
            ProfileUiState(
                person = person,
                own = true,
                loading = false,
                records = records,
                activities = activities,
                totals = totals,
                nextCursor = "next",
            )

        val other =
            own.copy(
                person = PersonSearchResult(SocialUser("u2", "Kim", "Berg"), relation),
                own = false,
                records = records.copy(longestRide = null, lifts = records.lifts.take(1)),
            )
    }
}
