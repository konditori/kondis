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
                Result.retry()
            } catch (error: HttpException) {
                logFailure(TAG, "Could not sync the strength workout", error)
                if (error.code() in 400..499 && error.code() != 429) Result.failure() else Result.retry()
            }
    }

private const val TAG = "KondisStrength"
