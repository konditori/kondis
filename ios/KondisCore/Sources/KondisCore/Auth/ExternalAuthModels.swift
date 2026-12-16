import Foundation

/// RFC 9728 protected-resource metadata: which authorization server guards a resource.
public struct ProtectedResourceMetadata: Codable, Hashable, Sendable {
    public var resource: String?
    public var authorizationServers: [String]
    public var scopesSupported: [String]

    public init(resource: String? = nil, authorizationServers: [String] = [], scopesSupported: [String] = []) {
        self.resource = resource
        self.authorizationServers = authorizationServers
        self.scopesSupported = scopesSupported
    }

    enum CodingKeys: String, CodingKey {
        case resource
        case authorizationServers = "authorization_servers"
        case scopesSupported = "scopes_supported"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        resource = try c.decodeIfPresent(String.self, forKey: .resource)
        authorizationServers = try c.decode(.authorizationServers, or: [])
        scopesSupported = try c.decode(.scopesSupported, or: [])
    }
}

/// RFC 8414 authorization-server metadata (or the OpenID Connect discovery document, which has the same
/// fields).
public struct AuthorizationServerMetadata: Codable, Hashable, Sendable {
    public var issuer: String
    public var authorizationEndpoint: String
    public var tokenEndpoint: String
    public var registrationEndpoint: String?
    public var revocationEndpoint: String?
    public var scopesSupported: [String]

    public init(
        issuer: String,
        authorizationEndpoint: String,
        tokenEndpoint: String,
        registrationEndpoint: String? = nil,
        revocationEndpoint: String? = nil,
        scopesSupported: [String] = []
    ) {
        self.issuer = issuer
        self.authorizationEndpoint = authorizationEndpoint
        self.tokenEndpoint = tokenEndpoint
        self.registrationEndpoint = registrationEndpoint
        self.revocationEndpoint = revocationEndpoint
        self.scopesSupported = scopesSupported
    }

    enum CodingKeys: String, CodingKey {
        case issuer
        case authorizationEndpoint = "authorization_endpoint"
        case tokenEndpoint = "token_endpoint"
        case registrationEndpoint = "registration_endpoint"
        case revocationEndpoint = "revocation_endpoint"
        case scopesSupported = "scopes_supported"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        issuer = try c.decode(String.self, forKey: .issuer)
        authorizationEndpoint = try c.decode(String.self, forKey: .authorizationEndpoint)
        tokenEndpoint = try c.decode(String.self, forKey: .tokenEndpoint)
        registrationEndpoint = try c.decodeIfPresent(String.self, forKey: .registrationEndpoint)
        revocationEndpoint = try c.decodeIfPresent(String.self, forKey: .revocationEndpoint)
        scopesSupported = try c.decode(.scopesSupported, or: [])
    }
}

/// Why a browser sign-in through a perimeter gateway failed. The app turns each case into a translated
/// message; a provider's own `error_description` is shown as the provider wrote it.
public enum ExternalAuthError: Error, Hashable, Sendable {
    /// The provider advertised no `registration_endpoint`, and manually configured clients are not supported.
    case registrationNotSupported
    /// RFC 7591 registration was refused; [message] is the provider's `error_description` or `error`.
    case registrationRejected(status: Int, message: String?)
    /// Registration answered 2xx without a usable `client_id`.
    case invalidRegistrationResponse
    /// The authorization endpoint redirected back with an `error` instead of a code.
    case authorizationDenied(code: String, description: String?)
    /// The redirect's `state` is not the one this app sent, so it may not answer this app's request.
    case stateMismatch
    /// The redirect carried neither a code nor an error.
    case incomplete
    /// The token endpoint refused a code exchange or refresh.
    case tokenRejected(status: Int, code: String?, description: String?)
    /// The token endpoint answered 2xx without a usable access token.
    case invalidTokenResponse

    /// Whether the token endpoint said the grant itself is no good (an OAuth error such as `invalid_grant`),
    /// so retrying cannot help and the browser sign-in must be redone. A network failure or a 5xx is
    /// temporary; the AppAuth library behind the Android client makes the same distinction
    /// (`TYPE_OAUTH_TOKEN_ERROR`).
    public var isPermanentTokenFailure: Bool {
        guard case let .tokenRejected(status, code, _) = self else { return false }
        return code != nil && status < 500
    }
}

extension ExternalAuthError: LocalizedError {
    /// An untranslated reason for logs; the app shows translated messages instead.
    public var errorDescription: String? {
        switch self {
        case .registrationNotSupported: "No registration_endpoint was advertised"
        case let .registrationRejected(status, message): "Registration failed (HTTP \(status))" + (message.map { ": \($0)" } ?? "")
        case .invalidRegistrationResponse: "Invalid client registration response"
        case let .authorizationDenied(code, description): code + (description.map { ": \($0)" } ?? "")
        case .stateMismatch: "The sign-in response state did not match"
        case .incomplete: "Sign-in did not complete"
        case let .tokenRejected(status, code, description):
            "Token request failed (HTTP \(status))" + ([code, description].compactMap { $0 }.map { ": \($0)" }.joined())
        case .invalidTokenResponse: "Invalid token response"
        }
    }
}
