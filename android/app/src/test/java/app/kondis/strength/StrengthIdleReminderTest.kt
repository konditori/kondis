package app.kondis.strength

import android.Manifest
import android.app.AlarmManager
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration
import java.time.Instant
import kotlin.math.abs

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class StrengthIdleReminderTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val notifications = StrengthNotifications(context)
    private val workout =
        StrengthWorkout(
            id = "w1",
            name = "Legs",
            status = "active",
            startedAt = Instant.now().minus(Duration.ofHours(1)).toString(),
        )

    @Before
    fun grant() {
        shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun posted(): List<Notification> =
        shadowOf(context.getSystemService(NotificationManager::class.java))
            .allNotifications
            .filter { it.extras.getString(Notification.EXTRA_TITLE) == "Are you still working out?" }

    /** As if the workout last changed at [at]. */
    private fun quietSince(at: Instant) {
        context
            .getSharedPreferences("strength_idle", Context.MODE_PRIVATE)
            .edit()
            .putString("id", workout.id)
            .putInt("state", workout.copy(summary = null, revision = 0).hashCode())
            .putLong("since", at.toEpochMilli())
            .commit()
    }

    @Test
    fun `a change schedules the question for half an hour later`() {
        notifications.update(workout)
        val alarm = shadowOf(context.getSystemService(AlarmManager::class.java)).peekNextScheduledAlarm()!!
        val due = Instant.now().plus(StrengthNotifications.IDLE).toEpochMilli()
        assertTrue(abs(alarm.triggerAtMs - due) < 5_000)
        assertEquals(emptyList<Notification>(), posted())
    }

    @Test
    fun `asks once the workout has gone half an hour without a change`() {
        quietSince(Instant.now().minus(Duration.ofMinutes(31)))
        notifications.remindIdle(workout)
        assertEquals(1, posted().size)
    }

    @Test
    fun `a set checked off recently holds the question back`() {
        quietSince(Instant.now().minus(Duration.ofMinutes(40)))
        val checked =
            workout.copy(
                blocks =
                    listOf(
                        StrengthBlock(
                            id = "b1",
                            exerciseId = "squat",
                            position = 1.0,
                            sets =
                                listOf(
                                    StrengthSet(
                                        id = "s1",
                                        position = 1.0,
                                        completedAt = Instant.now().minus(Duration.ofMinutes(5)).toString(),
                                    ),
                                ),
                        ),
                    ),
            )
        notifications.remindIdle(checked)
        assertEquals(emptyList<Notification>(), posted())
    }

    @Test
    fun `finishing the workout takes the question away`() {
        quietSince(Instant.now().minus(Duration.ofMinutes(31)))
        notifications.remindIdle(workout)
        notifications.update(null)
        assertEquals(emptyList<Notification>(), posted())
    }
}
