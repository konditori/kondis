package app.kondis.ui.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.ActivityRepository
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.logFailure
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.AppSettings
import app.kondis.data.settings.SettingsRepository
import app.kondis.model.UnitSystem
import app.kondis.ui.components.ActionError
import app.kondis.ui.components.toActionError
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import javax.inject.Inject

data class SettingsUiState(
    val settings: AppSettings = AppSettings(),
    val serverUrlDraft: String = AppSettings().serverUrl,
    val checking: Boolean = false,
    val connected: Boolean = false,
    val error: ActionError? = null,
) {
    val serverActive: Boolean get() = settings.accessToken != null || settings.accountId != null
}

@HiltViewModel
class SettingsViewModel
    @Inject
    constructor(
        private val settingsRepository: SettingsRepository,
        private val activityRepository: ActivityRepository,
        private val externalAuthManager: ExternalAuthManager,
        private val apiFactory: KondisApiFactory,
    ) : ViewModel() {
        private val draft = MutableStateFlow<String?>(null)
        private val checking = MutableStateFlow(false)
        private val connected = MutableStateFlow(false)
        private val error = MutableStateFlow<ActionError?>(null)

        val state: StateFlow<SettingsUiState> =
            combine(
                settingsRepository.settings,
                draft,
                checking,
                connected,
                error,
            ) { settings, draft, checking, connected, error ->
                SettingsUiState(settings, draft ?: settings.serverUrl, checking, connected, error)
            }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SettingsUiState())

        fun setServerUrlDraft(value: String) {
            draft.value = value
            connected.value = false
            error.value = null
        }

        /**
         * Saves the units here at once, then to the account so every device follows. Offline the choice stays
         * marked unsent, and goes to the account the next time the app reaches it.
         */
        fun setUnits(units: UnitSystem) {
            viewModelScope.launch {
                settingsRepository.setUnitSystem(units, pending = true)
                val settings = settingsRepository.settings.first()
                if (settings.accessToken == null) return@launch
                runCatching {
                    apiFactory.create(settings).updateMe(buildJsonObject { put("unitSystem", units.account) })
                }.logFailure(TAG, "Could not send the unit system to the account")
                    .onSuccess { settingsRepository.setUnitSystem(units) }
            }
        }

        fun signOut() {
            viewModelScope.launch {
                val _ = runCatching { activityRepository.logout() }.logFailure(TAG, "Could not sign out on the server")
                settingsRepository.setAccessToken(null)
                externalAuthManager.signOut()
            }
        }

        fun saveAndTest() {
            if (checking.value) return
            viewModelScope.launch {
                checking.value = true
                connected.value = false
                error.value = null
                runCatching {
                    settingsRepository.setServerUrl(state.value.serverUrlDraft)
                    draft.value = null
                    activityRepository.checkConnection()
                }.onSuccess {
                    connected.value = true
                }.logFailure(TAG, "Could not connect to the server")
                    .onFailure { error.value = it.toActionError() }
                checking.value = false
            }
        }
    }

private const val TAG = "KondisSettings"
