package app.kondis.strength

import android.content.Context
import androidx.hilt.work.HiltWorker
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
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
            } catch (_: IOException) {
                Result.retry()
            } catch (error: HttpException) {
                if (error.code() in 400..499 && error.code() != 429) Result.failure() else Result.retry()
            }
    }
