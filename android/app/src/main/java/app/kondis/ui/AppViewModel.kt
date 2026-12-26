package app.kondis.ui

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.kondis.data.auth.AuthTabLaunch
import app.kondis.data.auth.AuthorizationOutcome
import app.kondis.data.auth.ExternalAuthManager
import app.kondis.data.auth.ServerCapability
import app.kondis.data.auth.ServerCapabilityProber
import app.kondis.data.failureReason
import app.kondis.data.logFailure
import app.kondis.data.rejectsSession
import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.remote.LoginRequest
import app.kondis.data.settings.AppSettings
import app.kondis.data.settings.SettingsRepository
import app.kondis.recording.RecordingManager
import app.kondis.recording.RecordingMode
import app.kondis.recording.isActive
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import retrofit2.HttpException
import javax.inject.Inject

/**
 * Where the sign-in screen currently stands. A configured server is checked once (see
 * [AppViewModel.checkServer]) to detect whether it is reachable directly or sits behind a
 * perimeter OAuth/OIDC gateway, before any credentials are ever sent.
 */
sealed interface LoginStage {
    data object EnteringServer : LoginStage

    data object CheckingServer : LoginStage

    /** No gateway detected; sign in with a Kondis email and password. */
    data class DirectReady(
        val serverUrl: String,
    ) : LoginStage

    /** The server is uninitialized; setup must be completed in a web app before mobile login. */
    data class InitialSetupRequired(
        val serverUrl: String,
    ) : LoginStage

    /** A standards-based OAuth/OIDC gateway protects this server; sign in through the browser first. */
    data class OAuthReady(
        val serverUrl: String,
        val capability: ServerCapability.ExternalOAuth,
    ) : LoginStage

    /** The browser sign-in succeeded; a Kondis email and password are still required. */
    data class OAuthSignedIn(
        val serverUrl: String,
    ) : LoginStage

    /** A gateway is present but this app cannot complete its login automatically. */
    data class UnsupportedGateway(
        val serverUrl: String,
        val reason: String,
    ) : LoginStage
}

@HiltViewModel
class AppViewModel
    @Inject
    constructor(
        private val settingsRepository: SettingsRepository,
        private val apiFactory: KondisApiFactory,
        private val capabilityProber: ServerCapabilityProber,
        private val externalAuthManager: ExternalAuthManager,
        private val recordingManager: RecordingManager,
    ) : ViewModel() {
        private val _loginError = MutableStateFlow<String?>(null)
        val loginError: StateFlow<String?> = _loginError

        private val _loginStage = MutableStateFlow<LoginStage>(LoginStage.EnteringServer)
        val loginStage: StateFlow<LoginStage> = _loginStage

        private val _browserLaunch = Channel<AuthTabLaunch>(Channel.CONFLATED)

        /**
         * Emits what to launch for the external browser sign-in step, once: a launch asked for while the
         * app is in the background waits until it is opened again. Collected by `MainActivity`,
         * which owns the Auth Tab activity-result launcher (it must be registered on an
         * `ActivityResultCaller`, which a `@Composable` function is not).
         */
        val browserLaunch: Flow<AuthTabLaunch> = _browserLaunch.receiveAsFlow()

        /** True once the perimeter OAuth/OIDC session expired or was revoked and must be redone. */
        val reauthorizationRequired: StateFlow<Boolean> = externalAuthManager.reauthorizationRequired

        // A fabricated empty value makes the UI briefly look signed out while DataStore loads.
        val settings: StateFlow<AppSettings?> =
            settingsRepository.settings.stateIn(
                viewModelScope,
                SharingStarted.WhileSubscribed(5_000),
                null,
            )

        /** Only whether a recording is in progress: its state changes every second, and the whole app reads this. */
        val recordingActive: StateFlow<Boolean> =
            recordingManager.state
                .map { it.mode.isActive }
                .stateIn(viewModelScope, SharingStarted.Eagerly, recordingManager.state.value.mode.isActive)

        fun prepareRecordScreen() {
            if (recordingManager.state.value.mode == RecordingMode.Saved) {
                recordingManager.reset()
            }
        }

        init {
            viewModelScope.launch {
                val settings = settingsRepository.settings.first()
                val token = settings.accessToken ?: return@launch
                runCatching {
                    apiFactory.create(settings).me()
                }.logFailure(TAG, "Could not load the signed-in account")
                    .onFailure { error ->
                        if (error is HttpException && error.rejectsSession()) {
                            settingsRepository.setAccessToken(null)
                        }
                    }.onSuccess { user ->
                        settingsRepository.setAccount(user.id, user.role)
                        syncUnits(settings, user.unitSystem)
                    }
            }
            viewModelScope.launch {
                externalAuthManager.reauthorizationRequired.collect { required ->
                    if (required) checkServer(settingsRepository.settings.first().serverUrl)
                }
            }
        }

        /**
         * Units follow the account on every device. A choice made here that never reached the account is sent
         * first; otherwise the account's units replace this device's.
         */
        private suspend fun syncUnits(
            settings: AppSettings,
            accountUnits: String?,
        ) {
            val pending = settingsRepository.pendingUnitSystem()
            if (pending == null) {
                settingsRepository.adoptAccountUnitSystem(accountUnits)
                return
            }
            runCatching {
                apiFactory.create(settings).updateMe(buildJsonObject { put("unitSystem", pending.account) })
            }.logFailure(TAG, "Could not send the unit system to the account").onSuccess {
                settingsRepository.setUnitSystem(pending)
            }
        }

        /** Probes [rawUrl] without sending any credentials, then advances [loginStage] accordingly. */
        fun checkServer(rawUrl: String) =
            viewModelScope.launch {
                _loginError.value = null
                _loginStage.value = LoginStage.CheckingServer
                runCatching {
                    settingsRepository.setServerUrl(rawUrl)
                    val serverUrl = settingsRepository.settings.first().serverUrl
                    serverUrl to capabilityProber.probe(serverUrl)
                }.onSuccess { (serverUrl, capability) ->
                    when (capability) {
                        is ServerCapability.Direct -> {
                            _loginStage.value = LoginStage.DirectReady(serverUrl)
                        }

                        is ServerCapability.InitialSetupRequired -> {
                            _loginStage.value = LoginStage.InitialSetupRequired(serverUrl)
                        }

                        is ServerCapability.ExternalOAuth -> {
                            val stage = LoginStage.OAuthReady(serverUrl, capability)
                            _loginStage.value = stage
                            launchExternalAuth(stage)
                        }

                        is ServerCapability.UnsupportedGateway -> {
                            _loginStage.value =
                                LoginStage.UnsupportedGateway(
                                    serverUrl,
                                    capability.reason,
                                )
                        }
                    }
                }.logFailure(TAG, "Could not check the server")
                    .onFailure { error ->
                        _loginError.value = error.message ?: "Unable to reach the server"
                        _loginStage.value = LoginStage.EnteringServer
                    }
            }

        /** Starts the browser sign-in step for the currently detected OAuth gateway, if any. */
        fun startExternalAuth() =
            viewModelScope.launch {
                val stage = _loginStage.value as? LoginStage.OAuthReady ?: return@launch
                launchExternalAuth(stage)
            }

        private suspend fun launchExternalAuth(stage: LoginStage.OAuthReady) {
            _loginError.value = null
            runCatching { externalAuthManager.prepareAuthorizationRequest(stage.capability) }
                .logFailure(TAG, "Could not start browser sign-in")
                .onSuccess { launch -> _browserLaunch.send(launch) }
                .onFailure { error -> _loginError.value = error.message ?: "Unable to start browser sign-in" }
        }

        /** Call with the result from launching the [AuthTabLaunch] emitted on [browserLaunch]. */
        fun handleAuthTabResult(
            resultCode: Int,
            resultUri: Uri?,
        ) = viewModelScope.launch {
            applyOutcome(externalAuthManager.completeAuthorization(resultCode, resultUri))
        }

        private suspend fun applyOutcome(outcome: AuthorizationOutcome) {
            when (outcome) {
                is AuthorizationOutcome.Success -> {
                    val settings = settingsRepository.settings.first()
                    _loginError.value = null
                    // Who is still signed in to Kondis is done, and starts over at the next sign-in.
                    _loginStage.value =
                        if (settings.accessToken == null) {
                            LoginStage.OAuthSignedIn(settings.serverUrl)
                        } else {
                            LoginStage.EnteringServer
                        }
                }

                is AuthorizationOutcome.Failure -> {
                    if (_loginStage.value is LoginStage.OAuthReady) _loginError.value = outcome.message
                }
            }
        }

        fun login(
            serverUrl: String,
            email: String,
            password: String,
        ) = viewModelScope.launch {
            _loginError.value = null
            runCatching {
                settingsRepository.setServerUrl(serverUrl)
                val settings = settingsRepository.settings.first()
                apiFactory.create(settings).login(LoginRequest(email.trim(), password))
            }.onSuccess { response ->
                settingsRepository.setSession(response.accessToken, response.user.id, response.user.role)
                settingsRepository.adoptAccountUnitSystem(response.user.unitSystem)
                _loginStage.value = LoginStage.EnteringServer
            }.logFailure(TAG, "Could not sign in")
                .onFailure { error ->
                    if (error is HttpException && error.code() in 300..399) {
                        _loginError.value =
                            "The server redirected the API login request. Check that the configured URL points to the Kondis API."
                    } else {
                        _loginError.value = "Unable to sign in: ${error.failureReason()}"
                    }
                }
        }
    }

private const val TAG = "KondisApp"
