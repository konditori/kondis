package app.kondis.data

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import app.kondis.data.auth.DynamicClientRegistrar
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.local.KondisDatabase
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.di.AppModule
import app.kondis.location.DeviceLocation
import app.kondis.strength.StrengthNotifications
import app.kondis.strength.StrengthRepository
import okhttp3.OkHttpClient

/** The parts of the app that talk to a server and store what it says, wired as on a phone. */
open class TestPhone(
    protected val client: OkHttpClient = OkHttpClient(),
    openSettings: (Context, SecureSessionStore) -> SettingsRepository = ::SettingsRepository,
) : AutoCloseable {
    val context: Application = ApplicationProvider.getApplicationContext()
    val json = AppModule.provideJson()
    val database = Room.inMemoryDatabaseBuilder(context, KondisDatabase::class.java).build()
    val session = SecureSessionStore(context.also { FakeAndroidKeyStore.install() })
    val settings = openSettings(context, session)
    protected val auth = ExternalAuthManager(context, session, DynamicClientRegistrar(client, json))
    val apiFactory = KondisApiFactory(client, json, auth)
    val images = ImageLoader(context, apiFactory, settings)
    val repository = ActivityRepository(context, database.activityDao(), apiFactory, settings, json, images)
    val strength by lazy {
        StrengthRepository(
            database,
            apiFactory,
            settings,
            StrengthNotifications(context),
            DeviceLocation(context),
            context,
        )
    }

    override fun close() = database.close()
}
