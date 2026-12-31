package app.kondis.data.auth

import android.content.Context
import android.net.Uri
import androidx.annotation.VisibleForTesting
import androidx.browser.auth.AuthTabIntent
import androidx.core.net.toUri
import app.kondis.data.logFailure
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import net.openid.appauth.AppAuthConfiguration
import net.openid.appauth.AuthState
import net.openid.appauth.AuthorizationException
import net.openid.appauth.AuthorizationRequest
import net.openid.appauth.AuthorizationResponse
import net.openid.appauth.AuthorizationService
import net.openid.appauth.AuthorizationServiceConfiguration
import net.openid.appauth.ResponseTypeValues
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume

/** Thrown when this app cannot drive a discovered authorization server (for example, it requires
 * manual OAuth client configuration this app does not yet support). */
class ExternalAuthException(
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)

sealed interface AuthorizationOutcome {
    data class Success(
        val accessToken: String?,
    ) : AuthorizationOutcome

    data class Failure(
        val message: String,
    ) : AuthorizationOutcome
}

data class AuthTabLaunch(
    val authorizationUri: Uri,
    val redirectScheme: String,
)

@Singleton
class ExternalAuthManager
    @Inject
    constructor(
        @ApplicationContext context: Context,
        private val store: SecureSessionStore,
        private val clientRegistrar: DynamicClientRegistrar,
    ) {
        private val refreshes = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        private val refreshLock = Mutex()

        /** The refresh under way, read and changed with [refreshLock] held. */
        private var refresh: Refresh? = null

        @VisibleForTesting
        internal var appAuthConfiguration = AppAuthConfiguration.DEFAULT
        private val authService by lazy { AuthorizationService(context, appAuthConfiguration) }

        private val mutableReauthorizationRequired = MutableStateFlow(false)

        val reauthorizationRequired: StateFlow<Boolean> = mutableReauthorizationRequired.asStateFlow()

        suspend fun hasExternalSession(): Boolean = store.externalAuthState() != null

        suspend fun prepareAuthorizationRequest(capability: ServerCapability.ExternalOAuth): AuthTabLaunch =
            withContext(Dispatchers.IO) {
                val configuration =
                    AuthorizationServiceConfiguration(
                        capability.authorizationEndpoint.toUri(),
                        capability.tokenEndpoint.toUri(),
                        capability.registrationEndpoint?.toUri(),
                    )
                val clientId =
                    capability.registrationEndpoint?.let { endpoint ->
                        clientRegistrar.register(
                            endpoint = endpoint,
                            redirectUri = REDIRECT_URI.toString(),
                            clientUri = originOf(capability.resource),
                        )
                    }
                        ?: throw ExternalAuthException(
                            "This identity provider does not support automatic app registration " +
                                "(no registration_endpoint was advertised). Manual OAuth client " +
                                "configuration is not yet supported by this app.",
                        )
                val requestBuilder =
                    AuthorizationRequest.Builder(configuration, clientId, ResponseTypeValues.CODE, REDIRECT_URI)
                if (capability.scopes.isNotEmpty()) requestBuilder.setScopes(capability.scopes)

                requestBuilder.setAdditionalParameters(mapOf("resource" to capability.resource))
                val request = requestBuilder.build()
                store.setPendingAuthorizationRequest(request.jsonSerializeString())
                AuthTabLaunch(
                    authorizationUri = request.toUri(),
                    redirectScheme = REDIRECT_URI.scheme.orEmpty(),
                )
            }

        suspend fun completeAuthorization(
            resultCode: Int,
            resultUri: Uri?,
        ): AuthorizationOutcome {
            val failureMessage =
                when (resultCode) {
                    AuthTabIntent.RESULT_OK -> {
                        null
                    }

                    AuthTabIntent.RESULT_CANCELED -> {
                        "Sign-in was cancelled."
                    }

                    AuthTabIntent.RESULT_VERIFICATION_FAILED -> {
                        "The browser could not verify the app's sign-in callback."
                    }

                    AuthTabIntent.RESULT_VERIFICATION_TIMED_OUT -> {
                        "Verifying the sign-in callback address took too long. Check your connection and try again."
                    }

                    else -> {
                        "Sign-in did not complete (code $resultCode)."
                    }
                }
            // The request stays pending: a browser without Auth Tab reports a cancel before the redirect arrives.
            if (failureMessage != null) return AuthorizationOutcome.Failure(failureMessage)
            val pendingRequest =
                store.pendingAuthorizationRequest()?.let { json ->
                    runCatching { AuthorizationRequest.jsonDeserialize(json) }
                        .logFailure(TAG, "Could not read the pending sign-in request")
                        .getOrNull()
                }
            store.setPendingAuthorizationRequest(null)
            if (pendingRequest == null || resultUri == null) {
                return AuthorizationOutcome.Failure("Sign-in did not complete.")
            }
            val response =
                runCatching {
                    AuthorizationResponse.Builder(pendingRequest).fromUri(resultUri).build()
                }.logFailure(TAG, "Could not read the sign-in response").getOrNull()
                    ?: return AuthorizationOutcome.Failure("Sign-in did not complete.")

            if (response.state != pendingRequest.state) {
                return AuthorizationOutcome.Failure(
                    "The sign-in response did not match the pending request. Please try again.",
                )
            }

            // Signing in was refused: the redirect carries the reason in place of a code.
            if (response.authorizationCode == null) {
                return AuthorizationOutcome.Failure(
                    resultUri.getQueryParameter("error_description") ?: resultUri.getQueryParameter("error")
                        ?: "Sign-in did not complete.",
                )
            }

            val authState = AuthState(response, null)
            val outcome =
                withContext(Dispatchers.IO) {
                    suspendCancellableCoroutine<AuthorizationOutcome> { continuation ->
                        authService.performTokenRequest(
                            response.createTokenExchangeRequest(),
                        ) { tokenResponse, tokenException ->
                            authState.update(tokenResponse, tokenException)
                            if (tokenResponse != null) {
                                continuation.resume(AuthorizationOutcome.Success(authState.accessToken))
                            } else {
                                tokenException?.let { logFailure(TAG, "Token exchange failed", it) }
                                continuation.resume(
                                    AuthorizationOutcome.Failure(
                                        tokenException?.errorDescription ?: tokenException?.error
                                            ?: "Token exchange failed.",
                                    ),
                                )
                            }
                        }
                    }
                }
            if (outcome is AuthorizationOutcome.Success) {
                store.setExternalAuthState(authState.jsonSerializeString())
                mutableReauthorizationRequired.value = false
            }
            return outcome
        }

        /**
         * The gateway's access token, refreshed if it has expired. The server may accept each refresh token only once,
         * so callers share the refresh under way, and it runs to its end even when they give up: the new one has to
         * be stored. After a new sign-in callers get its token, without waiting for a refresh of the old one.
         */
        suspend fun freshAccessTokenOrNull(): String? =
            refreshLock
                .withLock {
                    val stateJson = store.externalAuthState() ?: return null
                    refresh?.takeIf { it.stateJson == stateJson }
                        ?: Refresh(stateJson, refreshes.async { refreshedAccessToken(stateJson) }).also { refresh = it }
                }.accessToken
                .await()

        private suspend fun refreshedAccessToken(stateJson: String): String? =
            try {
                refreshState(stateJson)
            } finally {
                refreshLock.withLock { if (refresh?.stateJson == stateJson) refresh = null }
            }

        private suspend fun refreshState(stateJson: String): String? {
            val authState =
                runCatching { AuthState.jsonDeserialize(stateJson) }
                    .logFailure(TAG, "Could not read the stored sign-in state")
                    .getOrNull() ?: return null
            var signInEnded = false
            val accessToken =
                suspendCancellableCoroutine<String?> { continuation ->
                    authState.performActionWithFreshTokens(authService) { token, _, exception ->
                        exception?.let { logFailure(TAG, "Could not refresh the access token", it) }
                        signInEnded =
                            exception != null &&
                            (authState.refreshToken == null || isPermanentOAuthFailure(exception))
                        continuation.resume(token)
                    }
                }
            // A sign-out or a new sign-in in the meantime stands.
            val current = store.replaceExternalAuthState(stateJson, authState.jsonSerializeString())
            if (current && signInEnded) mutableReauthorizationRequired.value = true
            return accessToken
        }

        suspend fun signOut() {
            store.clearExternalAuth()
            mutableReauthorizationRequired.value = false
        }

        /** Whether the provider refused the sign-in, rather than being in trouble itself. */
        private fun isPermanentOAuthFailure(exception: AuthorizationException): Boolean =
            exception.type == AuthorizationException.TYPE_OAUTH_TOKEN_ERROR &&
                exception.error !in setOf("server_error", "temporarily_unavailable")

        private fun originOf(resource: String): String =
            resource
                .toHttpUrlOrNull()
                ?.newBuilder()
                ?.encodedPath("/")
                ?.query(null)
                ?.fragment(null)
                ?.build()
                ?.toString()
                ?: resource

        /** A refresh of the stored [stateJson]. */
        private class Refresh(
            val stateJson: String,
            val accessToken: Deferred<String?>,
        )

        private companion object {
            val REDIRECT_URI = "org.kondis.app://kondis.org/oauth-callback".toUri()
        }
    }

private const val TAG = "KondisAuth"
