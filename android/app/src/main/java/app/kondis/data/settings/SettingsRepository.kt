package app.kondis.data.settings

import android.content.Context
import android.security.NetworkSecurityPolicy
import androidx.annotation.VisibleForTesting
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import app.kondis.data.auth.SecureSessionStore
import app.kondis.data.logFailure
import app.kondis.data.remote.KondisApiFactory
import app.kondis.model.UnitSystem
import app.kondis.ui.i18n.tr
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import java.io.IOException
import java.net.UnknownServiceException
import javax.inject.Inject
import javax.inject.Singleton

private val Context.settingsDataStore by preferencesDataStore(name = "settings")

data class AppSettings(
    val serverUrl: String = "",
    val unitSystem: UnitSystem = UnitSystem.Metric,
    val accessToken: String? = null,
    val accountId: String? = null,
    val role: String? = null,
) {
    val accountKey: String? get() = accountId?.let { "$serverUrl|$it" }
    val isAdmin: Boolean get() = role == "admin"
}

/**
 * Non-sensitive settings (server URL, unit system, account id) live in a plaintext Preferences
 * DataStore, unchanged from before. The Kondis session token now lives in
 * [SecureSessionStore]'s encrypted storage instead, alongside any external OAuth/OIDC session (see
 * [app.kondis.data.auth.ExternalAuthManager]) — both are exempt from Android backup/device
 * transfer, unlike this DataStore file.
 */
@Singleton
class SettingsRepository
    @VisibleForTesting
    constructor(
        private val context: Context,
        private val store: DataStore<Preferences>,
        private val secureSessionStore: SecureSessionStore,
    ) {
        @Inject
        constructor(
            @ApplicationContext context: Context,
            secureSessionStore: SecureSessionStore,
        ) : this(context, context.settingsDataStore, secureSessionStore)

        private val nonSensitiveSettings: Flow<AppSettings> =
            store.data
                .catch { error ->
                    if (error is IOException) {
                        logFailure(TAG, "Could not read settings; using the defaults", error)
                        emit(
                            androidx.datastore.preferences.core
                                .emptyPreferences(),
                        )
                    } else {
                        throw error
                    }
                }.map { preferences ->
                    AppSettings(
                        serverUrl = preferences[SERVER_URL].orEmpty(),
                        unitSystem =
                            preferences[UNIT_SYSTEM]
                                ?.let { value -> UnitSystem.entries.firstOrNull { it.name == value } }
                                ?: UnitSystem.Metric,
                        accountId = preferences[ACCOUNT_ID],
                        role = preferences[ACCOUNT_ROLE],
                    )
                }

        val settings: Flow<AppSettings> =
            combine(nonSensitiveSettings, secureSessionStore.kondisToken) { settings, token ->
                settings.copy(accessToken = token)
            }

        suspend fun setServerUrl(url: String) {
            val normalized = KondisApiFactory.normalizeBaseUrl(url)
            // The release app blocks plain HTTP; Kondis Dev does not.
            val plainHttpAllowed = NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted
            if (normalized.startsWith("http://") && !plainHttpAllowed) {
                throw UnknownServiceException(context.tr("server_url_needs_https"))
            }
            var changed = false
            store.edit { preferences ->
                if (preferences[SERVER_URL] != null && preferences[SERVER_URL] != normalized) {
                    preferences.remove(ACCOUNT_ID)
                    preferences.remove(ACCOUNT_ROLE)
                    changed = true
                }
                preferences[SERVER_URL] = normalized
            }
            if (changed) secureSessionStore.clearAll()
        }

        /**
         * Saves the units on this device. [pending] marks a choice the account has not heard of yet, so the
         * account's older value cannot replace it before it is sent.
         */
        suspend fun setUnitSystem(
            unitSystem: UnitSystem,
            pending: Boolean = false,
        ) {
            store.edit {
                it[UNIT_SYSTEM] = unitSystem.name
                if (pending) it[UNIT_SYSTEM_PENDING] = true else it.remove(UNIT_SYSTEM_PENDING)
            }
        }

        /** The units chosen here and not yet saved to the account, if any. */
        suspend fun pendingUnitSystem(): UnitSystem? {
            val preferences = store.data.first()
            if (preferences[UNIT_SYSTEM_PENDING] != true) return null
            return preferences[UNIT_SYSTEM]?.let { value -> UnitSystem.entries.firstOrNull { it.name == value } }
        }

        /** Takes the account's units ("metric" or "imperial"), unless a choice made here is still unsent. */
        suspend fun adoptAccountUnitSystem(value: String?) {
            val units = UnitSystem.fromAccount(value) ?: return
            store.edit {
                if (it[UNIT_SYSTEM_PENDING] != true) it[UNIT_SYSTEM] = units.name
            }
        }

        /** Clears or replaces only the Kondis session; leaves any external OAuth session untouched. */
        suspend fun setAccessToken(token: String?) {
            secureSessionStore.setKondisToken(token)
            if (token == null) {
                store.edit {
                    it.remove(ACCOUNT_ID)
                    it.remove(ACCOUNT_ROLE)
                }
            }
        }

        suspend fun setSession(
            token: String,
            accountId: String,
            role: String,
        ) {
            secureSessionStore.setKondisToken(token)
            store.edit {
                it[ACCOUNT_ID] = accountId
                it[ACCOUNT_ROLE] = role
            }
        }

        suspend fun setAccount(
            accountId: String,
            role: String,
        ) {
            store.edit {
                it[ACCOUNT_ID] = accountId
                it[ACCOUNT_ROLE] = role
            }
        }

        suspend fun setAccountId(accountId: String) {
            store.edit { it[ACCOUNT_ID] = accountId }
        }

        private companion object {
            val SERVER_URL = stringPreferencesKey("server_url")
            val UNIT_SYSTEM = stringPreferencesKey("unit_system")
            val UNIT_SYSTEM_PENDING = booleanPreferencesKey("unit_system_pending")
            val ACCOUNT_ID = stringPreferencesKey("account_id")
            val ACCOUNT_ROLE = stringPreferencesKey("account_role")
        }
    }

private const val TAG = "KondisSettings"
