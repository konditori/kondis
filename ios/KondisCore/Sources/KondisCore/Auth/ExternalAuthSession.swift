import Foundation

/// Where the external auth state is kept between launches: one secret slot (the keychain in the app).
public protocol ExternalAuthStorage: Sendable {
    func read() -> String?
    func write(_ value: String?)
}

/// Everything the perimeter OAuth/OIDC session needs after the browser sign-in: the provider's endpoints,
/// the registered client and the tokens. Stored as JSON, the counterpart of the AppAuth `AuthState` the
/// Android client keeps in encrypted preferences.
public struct ExternalAuthState: Codable, Hashable, Sendable {
    public var capability: ExternalOAuthCapability
    public var clientId: String
    public var accessToken: String?
    public var accessTokenExpiresAt: Date?
    public var refreshToken: String?
    public var idToken: String?

    /// A token this close to expiry is refreshed first, so it cannot expire on its way to the server
    /// (AppAuth's tolerance).
    public static let expiryTolerance: TimeInterval = 60

    public init(
        capability: ExternalOAuthCapability,
        clientId: String,
        accessToken: String? = nil,
        accessTokenExpiresAt: Date? = nil,
        refreshToken: String? = nil,
        idToken: String? = nil
    ) {
        self.capability = capability
        self.clientId = clientId
        self.accessToken = accessToken
        self.accessTokenExpiresAt = accessTokenExpiresAt
        self.refreshToken = refreshToken
        self.idToken = idToken
    }

    /// Whether the access token must be refreshed before use: there is none, or it expires within the
    /// tolerance. A token without a stated expiry is used until the server refuses it.
    public func needsRefresh(now: Date) -> Bool {
        guard let accessToken, !accessToken.isEmpty else { return true }
        guard let accessTokenExpiresAt else { return false }
        return accessTokenExpiresAt <= now.addingTimeInterval(Self.expiryTolerance)
    }

    /// Takes a token response. A refresh that issues no new refresh token keeps the old one.
    public mutating func update(with response: TokenResponse, now: Date) {
        accessToken = response.accessToken
        accessTokenExpiresAt = response.expiresIn.map { now.addingTimeInterval($0) }
        if let refreshToken = response.refreshToken { self.refreshToken = refreshToken }
        if let idToken = response.idToken { self.idToken = idToken }
    }
}

/// The outcome of asking for a usable gateway access token.
public enum FreshTokenResult: Hashable, Sendable {
    /// The server has no gateway session (it has no gateway, or the browser sign-in never happened).
    case noSession
    case token(String)
    /// A refresh failed for a reason that may pass, such as no network; the next request tries again.
    case unavailable(reason: String)
    /// The grant is no longer valid (expired or revoked); the browser sign-in must be redone.
    case reauthorizationRequired(reason: String)
}

/// The perimeter OAuth 2.0 session of the signed-in server: the authorization code flow with PKCE for a
/// dynamically registered public client, then token refresh and revocation. The browser step itself is the
/// app's (ASWebAuthenticationSession); everything else lives here so it is tested on any platform.
///
/// The app supports exactly one signed-in server at a time, so this is one slot rather than keyed by server
/// URL; the app clears it whenever the server URL changes. The state is read from [storage] on every call
/// rather than cached, so a slot cleared elsewhere is never resurrected.
public actor ExternalAuthSession {
    private let storage: any ExternalAuthStorage
    private let registrar: DynamicClientRegistrar
    private let tokens: OAuthTokenClient
    private let now: @Sendable () -> Date
    /// The refresh in flight; concurrent callers wait for it instead of spending the refresh token twice.
    private var refreshTask: Task<FreshTokenResult, Never>?

    public init(
        storage: any ExternalAuthStorage,
        transport: HTTPTransport = URLSessionTransport.shared,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.storage = storage
        registrar = DynamicClientRegistrar(transport: transport)
        tokens = OAuthTokenClient(transport: transport)
        self.now = now
    }

    /// The stored state, or nil when there is none or it cannot be read.
    public func currentState() -> ExternalAuthState? {
        guard let json = storage.read() else { return nil }
        return try? JSONDecoder().decode(ExternalAuthState.self, from: Data(json.utf8))
    }

    public func hasSession() -> Bool { currentState() != nil }

    /// Registers the app with the provider and builds the browser request. Manually configured clients are
    /// not supported, so a provider without RFC 7591 registration cannot be used.
    public func prepareAuthorization(_ capability: ExternalOAuthCapability) async throws -> AuthorizationRequest {
        guard let endpoint = capability.registrationEndpoint else { throw ExternalAuthError.registrationNotSupported }
        let clientId = try await registrar.register(
            endpoint: endpoint,
            redirectUri: OAuthRedirect.uri,
            clientUri: Self.clientUri(capability.resource)
        )
        return AuthorizationRequest(capability: capability, clientId: clientId)
    }

    /// Checks the browser's redirect against [request], redeems its code and stores the session.
    public func completeAuthorization(_ request: AuthorizationRequest, callback: URL) async throws {
        let code = try request.code(from: callback)
        let response = try await tokens.exchange(code: code, request: request)
        var state = ExternalAuthState(capability: request.capability, clientId: request.clientId)
        state.update(with: response, now: now())
        save(state)
    }

    /// A usable access token, refreshed first when it is missing or about to expire.
    public func freshAccessToken() async -> FreshTokenResult {
        if let refreshTask { return await refreshTask.value }
        guard let state = currentState() else { return .noSession }
        if !state.needsRefresh(now: now()), let token = state.accessToken { return .token(token) }
        let task = Task { await self.refresh(state) }
        refreshTask = task
        return await task.value
    }

    /// Forgets the session and returns what was stored, for [revoke].
    public func signOut() -> ExternalAuthState? {
        let state = currentState()
        storage.write(nil)
        return state
    }

    /// Revokes [state]'s refresh token (which ends its access tokens too), or its access token when there is
    /// no refresh token, where the provider has a revocation endpoint. Nothing to do otherwise.
    public nonisolated func revoke(_ state: ExternalAuthState) async throws {
        guard let endpoint = state.capability.revocationEndpoint else { return }
        if let refreshToken = state.refreshToken {
            try await tokens.revoke(token: refreshToken, typeHint: "refresh_token", clientId: state.clientId, endpoint: endpoint)
        } else if let accessToken = state.accessToken {
            try await tokens.revoke(token: accessToken, typeHint: "access_token", clientId: state.clientId, endpoint: endpoint)
        }
    }

    private func refresh(_ state: ExternalAuthState) async -> FreshTokenResult {
        defer { refreshTask = nil }
        guard let refreshToken = state.refreshToken else {
            return .reauthorizationRequired(reason: "The access token expired and there is no refresh token")
        }
        do {
            let response = try await tokens.refresh(
                refreshToken: refreshToken,
                clientId: state.clientId,
                tokenEndpoint: state.capability.tokenEndpoint
            )
            // A sign-out or a new sign-in while the request was out wins over this answer.
            guard let current = currentState() else { return .noSession }
            guard current == state else {
                if !current.needsRefresh(now: now()), let token = current.accessToken { return .token(token) }
                return .unavailable(reason: "The session changed during a token refresh")
            }
            var updated = state
            updated.update(with: response, now: now())
            save(updated)
            return .token(response.accessToken)
        } catch let error as ExternalAuthError where error.isPermanentTokenFailure {
            return .reauthorizationRequired(reason: errorReason(error))
        } catch {
            // The old token may still be good for a little while (it is inside the refresh tolerance).
            if let token = state.accessToken, let expiry = state.accessTokenExpiresAt, expiry > now() {
                return .token(token)
            }
            return .unavailable(reason: errorReason(error))
        }
    }

    private func save(_ state: ExternalAuthState) {
        guard let data = try? JSONEncoder().encode(state) else { return }
        storage.write(String(decoding: data, as: UTF8.self))
    }

    /// The `client_uri` to register: the origin of the protected server (`https://kondis.example/`).
    static func clientUri(_ resource: String) -> String {
        guard let url = URL(string: resource), let origin = ServerCapabilityProber.origin(of: url) else { return resource }
        return origin + "/"
    }
}
