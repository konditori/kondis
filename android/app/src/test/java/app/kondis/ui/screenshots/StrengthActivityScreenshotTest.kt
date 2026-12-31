package app.kondis.ui.screenshots

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import app.kondis.model.Activity
import app.kondis.model.ActivityImage
import app.kondis.model.SocialUser
import app.kondis.model.UnitSystem
import app.kondis.strength.KG_PER_LB
import app.kondis.strength.LoggedSets
import app.kondis.strength.StrengthSummary
import app.kondis.strength.StrengthSummaryLift
import app.kondis.strength.StrengthSummaryRecord
import app.kondis.strength.StrengthSummarySet
import app.kondis.strength.StrengthViewBlock
import app.kondis.strength.StrengthViewSet
import app.kondis.strength.WorkoutLifts
import app.kondis.ui.components.ActivityCard
import org.junit.Test
import org.robolectric.annotation.Config

/**
 * Renders a finished ten-lift workout on the feed card and on the activity page, in both themes, for design
 * review. Run with `./gradlew :app:recordRoborazziDebug --tests '*StrengthActivityScreenshotTest*'`;
 * images land in app/build/outputs/roborazzi.
 */
@Config(qualifiers = "w412dp-h1900dp-xxhdpi")
class StrengthActivityScreenshotTest : ScreenshotTest() {
    @Test
    fun cardLight() = capture("strength-card-light", padding = 16.dp) { Card() }

    /** Two photos from the gym, which sit between the workout's totals and its lifts. */
    @Test
    fun cardPhotosLight() = capture("strength-card-photos-light", padding = 16.dp) { Card(photos(2)) }

    /** Five photos: three in view, the last marked with the two more. */
    @Test
    fun cardPhotosDark() = capture("strength-card-photos-dark", dark = true, padding = 16.dp) { Card(photos(5)) }

    @Test
    fun setsLight() = capture("strength-sets-light", padding = 16.dp) { Sets() }

    /** A workout in a US gym, every set in pounds, seen by a lifter who uses metric. */
    @Test
    fun poundsDark() =
        capture("strength-pounds-dark", dark = true, padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                WorkoutLifts(pounds, UnitSystem.Metric)
                LoggedSets(poundBlocks, pounds, UnitSystem.Metric)
            }
        }

    @Test
    fun allLiftsLight() =
        capture("strength-all-lifts-light", padding = 16.dp) {
            WorkoutLifts(summary, UnitSystem.Metric, limit = Int.MAX_VALUE)
        }

    @Composable
    private fun Card(images: List<ActivityImage> = emptyList()) =
        ActivityCard(
            Activity(
                id = "a1",
                sport = "weight_training",
                name = "Saturday: Everything",
                description = null,
                excludeFromRankings = false,
                startedAt = "2026-12-05T10:00:00Z",
                timezoneOffsetMinutes = 60,
                metrics = null,
                createdAt = "2026-12-05T11:30:00Z",
                updatedAt = "2026-12-05T11:30:00Z",
                athlete = SocialUser("u1", "Alex", "Lindqvist"),
                likeCount = 2,
                commentCount = 1,
                strength = summary,
                images = images,
            ),
            UnitSystem.Metric,
            onClick = {},
            onLoadImage = { path, _ -> photo(path, width = 300, height = 400) },
        )

    @Composable
    private fun Sets() =
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            LoggedSets(blocks, summary, UnitSystem.Metric)
        }

    private companion object {
        fun photos(count: Int) =
            (1..count).map { ActivityImage(id = "p$it", preview = "p$it", width = 900, height = 1200) }

        fun sets(vararg pairs: Pair<Double?, Int>) = pairs.map { (weight, reps) -> StrengthSummarySet(weight, reps) }

        fun lift(
            id: String,
            name: String,
            equipment: String,
            sets: List<StrengthSummarySet>,
            yearRank: Int? = null,
        ) = StrengthSummaryLift(id, name, equipment, if (equipment == "barbell") 20.0 else null, sets, yearRank)

        val summary =
            StrengthSummary(
                durationSeconds = 5_400,
                workingSets = 29,
                volumeKg = 14_250.0,
                workoutId = "w1",
                records = listOf(StrengthSummaryRecord("deadlift", "Deadlift", "heaviest", 140.0, 5)),
                exercises =
                    listOf(
                        lift(
                            "squat",
                            "Squat",
                            "barbell",
                            sets(60.0 to 5, 80.0 to 3, 100.0 to 5, 100.0 to 5, 100.0 to 5),
                            2,
                        ),
                        lift("bench", "Bench press", "barbell", sets(70.0 to 8, 70.0 to 8, 70.0 to 7)),
                        lift("deadlift", "Deadlift", "barbell", sets(140.0 to 5)),
                        lift("ohp", "Overhead press", "barbell", sets(40.0 to 5, 42.5 to 5, 45.0 to 3), 3),
                        lift("row", "Barbell row", "barbell", sets(60.0 to 10, 60.0 to 10, 60.0 to 10)),
                        lift("curl", "Dumbbell curl", "dumbbell", sets(12.0 to 12, 12.0 to 10, 12.0 to 9)),
                        lift("legpress", "Leg press", "machine", sets(140.0 to 12, 180.0 to 12, 180.0 to 12)),
                        lift("pullup", "Pull-up", "bodyweight", sets(null to 10, null to 8, null to 7)),
                        lift("pulldown", "Lat pulldown", "cable", sets(55.0 to 10, 55.0 to 10, 50.0 to 12)),
                        lift("calf", "Calf raise", "machine", sets(100.0 to 15, 100.0 to 15, 100.0 to 15, 100.0 to 15)),
                    ),
                year = 2026,
            )

        fun lb(pounds: Double) = pounds * KG_PER_LB

        val pounds =
            StrengthSummary(
                durationSeconds = 3_900,
                workingSets = 9,
                volumeKg = lb(10_710.0),
                workoutId = "w2",
                exercises =
                    listOf(
                        lift(
                            "squat",
                            "Squat",
                            "barbell",
                            sets(
                                lb(185.0) to 5,
                                lb(225.0) to 5,
                                lb(225.0) to 5,
                                lb(225.0) to 4,
                            ),
                        ),
                        lift("bench", "Bench press", "barbell", sets(lb(135.0) to 8, lb(155.0) to 6, lb(155.0) to 6)),
                        lift("curl", "Dumbbell curl", "dumbbell", sets(lb(30.0) to 12, lb(30.0) to 10)),
                    ),
                year = 2026,
                weightUnit = "lb",
            )

        fun lbSet(
            pounds: Double,
            reps: Int,
            kind: String = "working",
            failed: Boolean = false,
        ) = StrengthViewSet(kind, lb(pounds), reps, failed = failed, enteredUnit = "lb")

        val poundBlocks =
            listOf(
                StrengthViewBlock(
                    "squat",
                    "Squat",
                    listOf(
                        lbSet(45.0, 10, "warmup"),
                        lbSet(135.0, 5, "warmup"),
                        lbSet(185.0, 5),
                        lbSet(225.0, 5),
                        lbSet(225.0, 5),
                        lbSet(225.0, 4, failed = true),
                    ),
                ),
                StrengthViewBlock(
                    "bench",
                    "Bench press",
                    listOf(lbSet(95.0, 8, "warmup"), lbSet(135.0, 8), lbSet(155.0, 6), lbSet(155.0, 6)),
                ),
                StrengthViewBlock("curl", "Dumbbell curl", listOf(lbSet(30.0, 12), lbSet(30.0, 10))),
            )

        fun set(
            weight: Double?,
            reps: Int,
            kind: String = "working",
            failed: Boolean = false,
            record: Boolean = false,
        ) = StrengthViewSet(
            kind,
            weight,
            reps,
            failed = failed,
            records = if (record) listOf("heaviest") else emptyList(),
        )

        val blocks =
            listOf(
                StrengthViewBlock(
                    "squat",
                    "Squat",
                    listOf(
                        set(20.0, 10, "warmup"),
                        set(40.0, 5, "warmup"),
                        set(60.0, 5),
                        set(80.0, 3),
                        set(100.0, 5),
                        set(100.0, 5),
                        set(100.0, 5),
                    ),
                ),
                StrengthViewBlock(
                    "deadlift",
                    "Deadlift",
                    listOf(set(20.0, 10, "warmup"), set(60.0, 5, "warmup"), set(140.0, 5, record = true)),
                ),
                StrengthViewBlock(
                    "ohp",
                    "Overhead press",
                    listOf(set(40.0, 5), set(42.5, 5), set(45.0, 3), set(47.5, 1, failed = true)),
                ),
                StrengthViewBlock("curl", "Dumbbell curl", listOf(set(12.0, 12), set(12.0, 10), set(12.0, 9))),
                StrengthViewBlock("pullup", "Pull-up", listOf(set(null, 10), set(null, 8), set(null, 7))),
            )
    }
}
