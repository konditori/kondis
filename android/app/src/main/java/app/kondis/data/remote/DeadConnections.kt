package app.kondis.data.remote

import android.os.SystemClock
import okhttp3.ConnectionPool
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit

/**
 * Drops the idle connections before a request when they are probably dead. A connection can die without a word, as
 * when the phone sleeps or changes networks, and each request sent on such a one waits out its whole timeout.
 *
 * That is the case when nothing was answered for [QUIET_MILLIS], and when a request timed out while nothing else was
 * answered either. A server that is slow with one request but answers others keeps its connections. Connections in
 * use, such as the one of the event stream, always stay.
 */
internal class DeadConnections(
    private val pool: ConnectionPool,
) : Interceptor {
    /** When the connections were last known to be good: at the last answer, or when the old ones were dropped. */
    private var provenAt = now()

    override fun intercept(chain: Interceptor.Chain): Response {
        val startedAt = dropDead()
        try {
            return chain.proceed(chain.request()).also { answered() }
        } catch (error: SocketTimeoutException) {
            timedOut(startedAt)
            throw error
        }
    }

    /** Under the lock, so that of many requests at once one drops them, and none picks one up before that. */
    @Synchronized
    private fun dropDead(): Long {
        val time = now()
        if (time - provenAt >= QUIET_MILLIS) {
            pool.evictAll()
            provenAt = time
        }
        return time
    }

    @Synchronized
    private fun answered() {
        provenAt = now()
    }

    /** Leaves the dropping to the next request: until this one has ended, its own connection counts as in use. */
    @Synchronized
    private fun timedOut(startedAt: Long) {
        if (provenAt <= startedAt) provenAt = startedAt - QUIET_MILLIS
    }

    private companion object {
        /** As long as OkHttp keeps an idle connection, but OkHttp's clock stands still while the phone sleeps. */
        val QUIET_MILLIS = TimeUnit.MINUTES.toMillis(5)

        fun now() = SystemClock.elapsedRealtime()
    }
}

/** For this client and all made from it, which share its connections. */
internal fun OkHttpClient.Builder.dropDeadConnections(): OkHttpClient.Builder {
    val pool = ConnectionPool()
    return connectionPool(pool).addInterceptor(DeadConnections(pool))
}
