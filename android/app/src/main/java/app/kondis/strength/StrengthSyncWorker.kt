package app.kondis.strength

import android.content.Context
import androidx.hilt.work.HiltWorker
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import app.kondis.data.logFailure
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import retrofit2.HttpException
import java.io.IOException

@HiltWorker
class StrengthSyncWorker
    @AssistedInject
    constructor(
        @Assisted context: Context,
        @Assisted params: WorkerParameters,
        private val repository: StrengthRepository,
    ) : CoroutineWorker(context, params) {
        override suspend fun doWork(): Result =
            try {
                repository.syncPending()
                Result.success()
            } catch (error: IOException) {
                logFailure(TAG, "Could not sync the strength workout; retrying", error)
                retry()
            } catch (error: HttpException) {
                logFailure(TAG, "Could not sync the strength workout", error)
                if (error.code() in 400..499 && error.code() != 429) Result.failure() else retry()
            }

        /**
         * The sync that tries once ends here, and the one that waits tries again later. It must not end as a failure:
         * WorkManager would then drop the sync queued behind it for a newer edit.
         */
        private fun retry(): Result = if (SYNC_NOW in tags) Result.success() else Result.retry()
    }

private const val TAG = "KondisStrength"
