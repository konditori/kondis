package app.kondis.di

import android.content.Context
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.room.Room
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import app.kondis.BuildConfig
import app.kondis.data.local.ActivityDao
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.dropDeadConnections
import app.kondis.recording.RecordingPersistence
import app.kondis.recording.RecordingStore
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.serialization.json.Json
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import javax.inject.Singleton

@dagger.Module
@InstallIn(SingletonComponent::class)
object AppModule {
    @Provides
    @Singleton
    fun provideJson(): Json =
        Json {
            ignoreUnknownKeys = true
            explicitNulls = false
            encodeDefaults = true
        }

    @Provides
    @Singleton
    fun provideHttpClient(): OkHttpClient =
        OkHttpClient
            .Builder()
            // The app asks for eight things as it opens. With OkHttp's five at a time, the feed may wait for the others.
            .dispatcher(Dispatcher().apply { maxRequestsPerHost = 10 })
            .apply {
                if (BuildConfig.DEBUG) {
                    addInterceptor(HttpLoggingInterceptor().apply { level = HttpLoggingInterceptor.Level.BASIC })
                }
            }.dropDeadConnections()
            .build()

    @Provides
    @Singleton
    fun provideDatabase(
        @ApplicationContext context: Context,
    ): KondisDatabase =
        Room
            .databaseBuilder(context, KondisDatabase::class.java, "kondis.db")
            .addMigrations(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4)
            .build()

    /** The whole app's lifecycle: started while any of its screens shows. */
    @Provides
    fun provideAppLifecycle(): Lifecycle = ProcessLifecycleOwner.get().lifecycle

    @Provides
    fun provideActivityDao(database: KondisDatabase): ActivityDao = database.activityDao()

    @Provides
    @Singleton
    fun provideRecordingPersistence(store: RecordingStore): RecordingPersistence = store

    private val MIGRATION_1_2 =
        object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE activities ADD COLUMN isLocal INTEGER NOT NULL DEFAULT 0")
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS queued_workouts (
                        localActivityId TEXT NOT NULL PRIMARY KEY,
                        gpxPath TEXT NOT NULL,
                        title TEXT NOT NULL,
                        startedAt TEXT NOT NULL,
                        uploadStarted INTEGER NOT NULL DEFAULT 0
                    )
                    """.trimIndent(),
                )
            }
        }

    private val MIGRATION_2_3 =
        object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("DROP TABLE queued_workouts")
                db.execSQL("DROP TABLE activity_details")
                db.execSQL("DROP TABLE activities")
                db.execSQL(
                    """
                    CREATE TABLE activities (
                        accountKey TEXT NOT NULL,
                        id TEXT NOT NULL,
                        startedAt TEXT NOT NULL,
                        searchableText TEXT NOT NULL,
                        payload TEXT NOT NULL,
                        isLocal INTEGER NOT NULL,
                        PRIMARY KEY(accountKey, id)
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    """
                    CREATE TABLE activity_details (
                        accountKey TEXT NOT NULL,
                        id TEXT NOT NULL,
                        payload TEXT NOT NULL,
                        cachedAt INTEGER NOT NULL,
                        PRIMARY KEY(accountKey, id)
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    """
                    CREATE TABLE queued_workouts (
                        accountKey TEXT NOT NULL,
                        localActivityId TEXT NOT NULL,
                        gpxPath TEXT NOT NULL,
                        title TEXT NOT NULL,
                        startedAt TEXT NOT NULL,
                        uploadStarted INTEGER NOT NULL,
                        PRIMARY KEY(accountKey, localActivityId)
                    )
                    """.trimIndent(),
                )
            }
        }

    private val MIGRATION_3_4 =
        object : Migration(3, 4) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    "CREATE TABLE strength_cache (accountKey TEXT NOT NULL PRIMARY KEY, document TEXT, catalog TEXT NOT NULL)",
                )
                db.execSQL(
                    """
                    CREATE TABLE pending_strength_op (
                        accountKey TEXT NOT NULL, workoutId TEXT NOT NULL, opId TEXT NOT NULL,
                        sequence INTEGER NOT NULL, payload TEXT NOT NULL,
                        PRIMARY KEY(accountKey, workoutId, opId)
                    )
                    """.trimIndent(),
                )
            }
        }
}
