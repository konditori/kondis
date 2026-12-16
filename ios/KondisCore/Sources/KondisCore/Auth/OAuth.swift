import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// The app-owned redirect for every browser sign-in, the same as the Android client's. Its scheme is the
/// reverse of kondis.org, as RFC 8252 recommends, and it names a host because consent screens such as
/// Cloudflare Access's show the redirect URI's host (a URI without one shows up as "null"). It depends on no
/// Kondis-hosted service and on no callback route of the self-hosted server.
public enum OAuthRedirect {
    public static let scheme = "org.kondis.app"
    public static let uri = "org.kondis.app://kondis.org/oauth-callback"
}

/// One browser sign-in in progress: what was sent to the authorization endpoint and the secrets needed to
/// check and redeem its answer. It lives only for the length of the browser session.
public struct AuthorizationRequest: Hashable, Sendable {
    public var capability: ExternalOAuthCapability
    public var clientId: String
    public var redirectUri: String
    public var state: String
    public var nonce: String
    public var pkce: PKCE

    public init(
        capability: ExternalOAuthCapability,
        clientId: String,
        redirectUri: String = OAuthRedirect.uri,
        state: String = randomURLSafeString(byteCount: 16),
        nonce: String = randomURLSafeString(byteCount: 16),
        pkce: PKCE = .generate()
    ) {
        self.capability = capability
        self.clientId = clientId
        self.redirectUri = redirectUri
        self.state = state
        self.nonce = nonce
        self.pkce = pkce
    }

    /// The authorization endpoint with this request's parameters, keeping any query the endpoint already
    /// has. The RFC 8707 `resource` asks for a token for the server's API, as the Android client does.
    public func url() throws -> URL {
        guard var components = URLComponents(string: capability.authorizationEndpoint) else {
            throw KondisError("Invalid authorization endpoint \(capability.authorizationEndpoint)")
        }
        var parameters: [(String, String)] = [
            ("redirect_uri", redirectUri),
            ("client_id", clientId),
            ("response_type", "code"),
            ("state", state),
            ("nonce", nonce),
        ]
        if !capability.scopes.isEmpty { parameters.append(("scope", capability.scopes.joined(separator: " "))) }
        parameters += [
            ("code_challenge", pkce.challenge),
            ("code_challenge_method", pkce.method),
            ("resource", capability.resource),
        ]
        let existing = components.percentEncodedQuery.flatMap { $0.isEmpty ? nil : $0 }
        components.percentEncodedQuery = ([existing].compactMap { $0 } + [formEncode(parameters)]).joined(separator: "&")
        guard let url = components.url else {
            throw KondisError("Invalid authorization endpoint \(capability.authorizationEndpoint)")
        }
        return url
    }

    /// The authorization code in the redirect [callback], after checking it answers this request.
    public func code(from callback: URL) throws -> String {
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? {
            items.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 }
        }
        if let error = value("error") {
            throw ExternalAuthError.authorizationDenied(code: error, description: value("error_description"))
        }
        guard value("state") == state else { throw ExternalAuthError.stateMismatch }
        guard let code = value("code") else { throw ExternalAuthError.incomplete }
        return code
    }
}

/// An RFC 6749 token endpoint answer.
public struct TokenResponse: Decodable, Hashable, Sendable {
    public var accessToken: String
    public var tokenType: String?
    /// Seconds until the access token expires, when the provider says.
    public var expiresIn: Double?
    public var refreshToken: String?
    public var idToken: String?
    public var scope: String?

    public init(
        accessToken: String,
        tokenType: String? = nil,
        expiresIn: Double? = nil,
        refreshToken: String? = nil,
        idToken: String? = nil,
        scope: String? = nil
    ) {
        self.accessToken = accessToken
        self.tokenType = tokenType
        self.expiresIn = expiresIn
        self.refreshToken = refreshToken
        self.idToken = idToken
        self.scope = scope
    }

    enum CodingKeys: String, CodingKey {
        case accessToken = "access_token"
        case tokenType = "token_type"
        case expiresIn = "expires_in"
        case refreshToken = "refresh_token"
        case idToken = "id_token"
        case scope
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        accessToken = try c.decode(String.self, forKey: .accessToken)
        tokenType = try c.decodeIfPresent(String.self, forKey: .tokenType)
        // Some providers send expires_in as a string.
        if let seconds = try? c.decodeIfPresent(Double.self, forKey: .expiresIn) {
            expiresIn = seconds
        } else {
            expiresIn = (try? c.decodeIfPresent(String.self, forKey: .expiresIn)).flatMap { Double($0) }
        }
        refreshToken = try c.decodeIfPresent(String.self, forKey: .refreshToken)
        idToken = try c.decodeIfPresent(String.self, forKey: .idToken)
        scope = try c.decodeIfPresent(String.self, forKey: .scope)
    }
}

/// The token and revocation endpoints of an authorization server, for a public client (no secret; the
/// client is identified by `client_id` and proves the code with PKCE).
public struct OAuthTokenClient: Sendable {
    public let transport: HTTPTransport

    public init(transport: HTTPTransport = URLSessionTransport.shared) {
        self.transport = transport
    }

    /// Redeems the code of [request]'s redirect.
    public func exchange(code: String, request: AuthorizationRequest) async throws -> TokenResponse {
        try await tokenRequest(request.capability.tokenEndpoint, [
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", request.redirectUri),
            ("client_id", request.clientId),
            ("code_verifier", request.pkce.verifier),
        ])
    }

    /// A new access token for [refreshToken]. No scope is sent, so the grant keeps the scopes it had.
    public func refresh(refreshToken: String, clientId: String, tokenEndpoint: String) async throws -> TokenResponse {
        try await tokenRequest(tokenEndpoint, [
            ("grant_type", "refresh_token"),
            ("refresh_token", refreshToken),
            ("client_id", clientId),
        ])
    }

    /// Revokes [token] (RFC 7009). A token the server does not know still answers 200.
    public func revoke(token: String, typeHint: String, clientId: String, endpoint: String) async throws {
        let (data, response) = try await transport.send(formPost(endpoint, [
            ("token", token),
            ("token_type_hint", typeHint),
            ("client_id", clientId),
        ]))
        guard (200 ..< 300).contains(response.statusCode) else {
            throw HTTPError(status: response.statusCode, body: data, headers: response.headerDictionary)
        }
    }

    private func tokenRequest(_ endpoint: String, _ parameters: [(String, String)]) async throws -> TokenResponse {
        let (data, response) = try await transport.send(formPost(endpoint, parameters))
        guard (200 ..< 300).contains(response.statusCode) else {
            let error = try? JSONDecoder().decode(OAuthErrorBody.self, from: data)
            throw ExternalAuthError.tokenRejected(
                status: response.statusCode,
                code: error?.error,
                description: error?.errorDescription
            )
        }
        do {
            return try JSONDecoder().decode(TokenResponse.self, from: data)
        } catch {
            throw ExternalAuthError.invalidTokenResponse
        }
    }

    private func formPost(_ endpoint: String, _ parameters: [(String, String)]) throws -> URLRequest {
        guard let url = URL(string: endpoint) else { throw KondisError("Invalid OAuth endpoint \(endpoint)") }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = Data(formEncode(parameters).utf8)
        return request
    }
}

/// An RFC 6749 or RFC 7591 error body.
struct OAuthErrorBody: Decodable {
    var error: String?
    var errorDescription: String?

    enum CodingKeys: String, CodingKey {
        case error
        case errorDescription = "error_description"
    }
}

/// `name=value&…` with everything but RFC 3986 unreserved characters percent-encoded, so a value can carry
/// `+`, `&` or `=` safely in a query or an `application/x-www-form-urlencoded` body.
func formEncode(_ parameters: [(String, String)]) -> String {
    var unreserved = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
    unreserved.insert(charactersIn: "-._~")
    func encode(_ value: String) -> String { value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? value }
    return parameters.map { "\(encode($0.0))=\(encode($0.1))" }.joined(separator: "&")
}
