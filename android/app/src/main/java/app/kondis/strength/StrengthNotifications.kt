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
import app.kondis.MainActivity
import app.kondis.R
import app.kondis.ui.i18n.tr
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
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

        fun update(workout: StrengthWorkout?) {
            if (workout == null) {
                cancel()
                return
            }
            val now = Instant.now()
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
                } catch (_: SecurityException) {
                    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, end.toEpochMilli(), restAlarm)
                }
            }
            if (!canNotify()) return
            channels()
            val resting = end != null && workout.pausedAt == null
            val notice =
                Notification
                    .Builder(context, ONGOING)
                    .setSmallIcon(R.mipmap.ic_launcher)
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
            if (Build.VERSION.SDK_INT_FULL >= Build.VERSION_CODES_FULL.BAKLAVA_1) {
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
                    .setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle(context.tr("strength_rest_over"))
                    .setContentText(workout.name)
                    .setContentIntent(openApp())
                    .setAutoCancel(true)
                    .build(),
            )
        }

        fun cancel() {
            alarms.cancel(pending(REST_END, null))
            notifications.cancel(ONGOING_ID)
            notifications.cancel(REST_ID)
        }

        private fun canNotify() =
            Build.VERSION.SDK_INT < 33 ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED

        private fun channels() {
            notifications.createNotificationChannel(
                NotificationChannel(ONGOING, context.tr("strength_train"), NotificationManager.IMPORTANCE_LOW),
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
            internal const val REST_END = "app.kondis.strength.REST_END"
            internal const val ADD_REST = "app.kondis.strength.ADD_REST"
            internal const val SKIP_REST = "app.kondis.strength.SKIP_REST"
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
        val end = intent.getStringExtra("end") ?: return
        val action = intent.action ?: return
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                repository.handleRestNotification(id, end, action)
            } finally {
                pending.finish()
            }
        }
    }
}
