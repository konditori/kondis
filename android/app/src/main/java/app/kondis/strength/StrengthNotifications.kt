package app.kondis.strength

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import app.kondis.MainActivity
import app.kondis.R
import app.kondis.data.logFailure
import app.kondis.ui.i18n.tr
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class StrengthNotifications
    @Inject
    constructor(
        @ApplicationContext private val context: Context,
    ) {
        private val notifications = context.getSystemService(NotificationManager::class.java)
        private val alarms = context.getSystemService(AlarmManager::class.java)
        private val idle = context.getSharedPreferences("strength_idle", Context.MODE_PRIVATE)

        fun update(workout: StrengthWorkout?) {
            if (workout == null) {
                cancel()
                return
            }
            val now = Instant.now()
            scheduleIdleReminder(workout, now)
            val end = workout.restEndsAt?.let(Instant::parse)?.takeIf { it.isAfter(now) }
            val restAlarm = pending(REST_END, workout)
            alarms.cancel(restAlarm)
            if (end != null && workout.pausedAt == null) {
                val exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()
                try {
                    if (exact) {
                        alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, end.toEpochMilli(), restAlarm)
                    } else {
                        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, end.toEpochMilli(), restAlarm)
                    }
                } catch (error: SecurityException) {
                    logFailure(TAG, "Could not set an exact rest alarm; setting an inexact one", error)
                    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, end.toEpochMilli(), restAlarm)
                }
            }
            if (!canNotify()) return
            channels()
            val resting = end != null && workout.pausedAt == null
            val notice =
                Notification
                    .Builder(context, ONGOING)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(workout.name)
                    .setContentIntent(openApp())
                    .setOnlyAlertOnce(true)
                    .setOngoing(true)
                    .setShowWhen(true)
                    .setWhen(
                        if (resting) {
                            end.toEpochMilli()
                        } else {
                            now
                                .minusSeconds(
                                    workoutSeconds(workout, now),
                                ).toEpochMilli()
                        },
                    ).setUsesChronometer(workout.pausedAt == null)
                    .setChronometerCountDown(resting)
            if (resting) {
                notice.setContentText(context.tr("strength_rest_edit"))
                notice.addAction(
                    Notification.Action
                        .Builder(
                            null,
                            context.tr("strength_rest_more"),
                            pending(ADD_REST, workout),
                        ).build(),
                )
                notice.addAction(
                    Notification.Action
                        .Builder(
                            null,
                            context.tr("strength_rest_stop"),
                            pending(SKIP_REST, workout),
                        ).build(),
                )
            }
            // SDK_INT_FULL itself is new in Android 16: reading it on an older phone would crash.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA &&
                Build.VERSION.SDK_INT_FULL >= Build.VERSION_CODES_FULL.BAKLAVA_1
            ) {
                notice.setRequestPromotedOngoing(true)
            }
            notifications.notify(ONGOING_ID, notice.build())
        }

        fun restEnded(workout: StrengthWorkout) {
            update(workout)
            if (!canNotify()) return
            channels()
            notifications.notify(
                REST_ID,
                Notification
                    .Builder(context, REST)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(context.tr("strength_rest_over"))
                    .setContentText(workout.name)
                    .setContentIntent(openApp())
                    .setAutoCancel(true)
                    .build(),
            )
        }

        /**
         * "Are you still working out?", as StrengthLog asks: once a workout has gone [IDLE] without a change,
         * so one left running by mistake gets finished or discarded before it runs for hours. Posted once per
         * quiet spell; the next change starts the clock again.
         */
        fun remindIdle(workout: StrengthWorkout) {
            val due = lastChange(workout).plus(IDLE)
            if (Instant.now().isBefore(due) || !canNotify()) return
            channels()
            notifications.notify(
                IDLE_ID,
                Notification
                    .Builder(context, IDLE_CHANNEL)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(context.tr("strength_idle_title"))
                    .setContentText(context.tr("strength_idle_text", workout.name))
                    .setStyle(Notification.BigTextStyle().bigText(context.tr("strength_idle_text", workout.name)))
                    .setContentIntent(openApp())
                    .setAutoCancel(true)
                    .build(),
            )
        }

        fun cancel() {
            alarms.cancel(pending(REST_END, null))
            alarms.cancel(pending(IDLE_CHECK, null))
            idle.edit { clear() }
            notifications.cancel(ONGOING_ID)
            notifications.cancel(REST_ID)
            notifications.cancel(IDLE_ID)
        }

        /**
         * When the workout last changed: a set checked off, or any edit here or on another device (the workout
         * then differs from the one seen before). The ticking clock is no change.
         */
        private fun lastChange(workout: StrengthWorkout): Instant {
            val seen = idle.getLong("since", 0).takeIf { idle.getString("id", null) == workout.id }
            val checked = workout.blocks.flatMap { it.sets }.mapNotNull { it.completedAt?.let(Instant::parse) }
            return (checked + Instant.parse(workout.startedAt) + listOfNotNull(seen?.let(Instant::ofEpochMilli)))
                .max()
        }

        private fun scheduleIdleReminder(
            workout: StrengthWorkout,
            now: Instant,
        ) {
            // The workout's own content, not its revision, so a change made offline counts before it syncs.
            val state = workout.copy(summary = null, revision = 0).hashCode()
            if (idle.getString("id", null) != workout.id || idle.getInt("state", 0) != state) {
                idle.edit {
                    putString("id", workout.id)
                    putInt("state", state)
                    putLong("since", now.toEpochMilli())
                }
                notifications.cancel(IDLE_ID)
            }
            val check = pending(IDLE_CHECK, workout)
            alarms.cancel(check)
            val due = lastChange(workout).plus(IDLE)
            // An inexact alarm is fine: a reminder a few minutes late is still a reminder.
            if (due.isAfter(now)) alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, due.toEpochMilli(), check)
        }

        private fun canNotify() =
            Build.VERSION.SDK_INT < 33 ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED

        private fun channels() {
            notifications.createNotificationChannel(
                NotificationChannel(ONGOING, context.tr("record_strength"), NotificationManager.IMPORTANCE_LOW),
            )
            notifications.createNotificationChannel(
                NotificationChannel(
                    IDLE_CHANNEL,
                    context.tr("strength_idle_channel"),
                    NotificationManager.IMPORTANCE_DEFAULT,
                ),
            )
            notifications.createNotificationChannel(
                NotificationChannel(
                    REST,
                    context.tr("strength_rest_edit"),
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    enableVibration(true)
                },
            )
        }

        private fun openApp(): PendingIntent =
            PendingIntent.getActivity(
                context,
                0,
                Intent(context, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )

        private fun pending(
            action: String,
            workout: StrengthWorkout?,
        ): PendingIntent =
            PendingIntent.getBroadcast(
                context,
                0,
                Intent(context, StrengthNotificationReceiver::class.java)
                    .setAction(action)
                    .putExtra("id", workout?.id)
                    .putExtra("end", workout?.restEndsAt),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )

        companion object {
            private const val ONGOING = "strength_workout"
            private const val REST = "strength_rest"
            private const val ONGOING_ID = 101
            private const val REST_ID = 102
            private const val IDLE_ID = 103
            private const val IDLE_CHANNEL = "strength_idle"

            /** How long a workout may go without a change before the app asks if it is still going. */
            internal val IDLE: Duration = Duration.ofMinutes(30)
            internal const val REST_END = "app.kondis.strength.REST_END"
            internal const val ADD_REST = "app.kondis.strength.ADD_REST"
            internal const val SKIP_REST = "app.kondis.strength.SKIP_REST"
            internal const val IDLE_CHECK = "app.kondis.strength.IDLE_CHECK"
        }
    }

@AndroidEntryPoint
class StrengthNotificationReceiver : BroadcastReceiver() {
    @Inject lateinit var repository: StrengthRepository

    override fun onReceive(
        context: Context,
        intent: Intent,
    ) {
        val id = intent.getStringExtra("id") ?: return
        val action = intent.action ?: return
        val end = intent.getStringExtra("end")
        if (end == null && action != StrengthNotifications.IDLE_CHECK) return
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                if (end == null) repository.handleIdleCheck(id) else repository.handleRestNotification(id, end, action)
            } finally {
                pending.finish()
            }
        }
    }
}

private const val TAG = "KondisStrength"
