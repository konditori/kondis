package app.kondis

import android.app.Application
import androidx.hilt.work.HiltWorkerFactory
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.work.Configuration
import androidx.work.WorkManager
import app.kondis.data.ActivityRepository
import app.kondis.strength.StrengthRepository
import app.kondis.ui.components.forgetRouteMaps
import dagger.Lazy
import dagger.hilt.android.HiltAndroidApp
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltAndroidApp
class KondisApplication :
    Application(),
    Configuration.Provider {
    @Inject
    lateinit var workerFactory: HiltWorkerFactory

    @Inject
    lateinit var activityRepository: Lazy<ActivityRepository>

    @Inject
    lateinit var strengthRepository: Lazy<StrengthRepository>

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder().setWorkerFactory(workerFactory).build()

    override fun onCreate() {
        super.onCreate()
        WorkManager.initialize(this, workManagerConfiguration)
        val app = ProcessLifecycleOwner.get()
        app.lifecycleScope.launch {
            app.repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch { activityRepository.get().retryQueuedWorkoutsWhileShowing() }
                launch { strengthRepository.get().sendWaitingEditsWhileShowing() }
            }
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_BACKGROUND) forgetRouteMaps()
    }
}
