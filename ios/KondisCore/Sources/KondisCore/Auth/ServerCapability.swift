import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// The OAuth/OIDC gateway in front of a server, from its RFC 9728 and RFC 8414 metadata.
public struct ExternalOAuthCapability: Codable, Hashable, Sendable {
    public var issuer: String
    public var authorizationEndpoint: String
    public var tokenEndpoint: String
    public var registrationEndpoint: String?
    /// The token to request access for: the server's API base (`https://kondis.example/api/v1`), sent as
    /// the RFC 8707 `resource` indicator.
    public var resource: String
    public var scopes: [String]
    /// The RFC 7009 endpoint for revoking tokens on sign-out, when the provider has one.
    public var revocationEndpoint: String?

    public init(
        issuer: String,
        authorizationEndpoint: String,
        tokenEndpoint: String,
        registrationEndpoint: String?,
        resource: String,
        scopes: [String],
        revocationEndpoint: String? = nil
    ) {
        self.issuer = issuer
        self.authorizationEndpoint = authorizationEndpoint
        self.tokenEndpoint = tokenEndpoint
        self.registrationEndpoint = registrationEndpoint
        self.resource = resource
        self.scopes = scopes
        self.revocationEndpoint = revocationEndpoint
    }
}

public enum ServerCapability: Hashable, Sendable {
    /// No gateway: sign in with a Kondis email and password.
    case direct
    /// The server is not set up yet; finish setup in the web app first.
    case initialSetupRequired
    /// A standards-based gateway; sign in through the browser first.
    case externalOAuth(ExternalOAuthCapability)
    /// A gateway this app cannot sign in through.
    case unsupportedGateway(reason: String)
}

/// Calls `GET /api/v1/auth/capabilities` without credentials and reads what stands in front of the server.
///
/// A clean 200 means there is no gateway. A 401 that advertises OAuth/OIDC discovery metadata (RFC 9728 or
/// RFC 8414, which is what Cloudflare Access sends once Managed OAuth is enabled) means a browser sign-in
/// comes first. Anything else, such as a 302 to a login page, is reported as unsupported: this app never
/// scrapes a browser cookie to work around it. Redirects are not followed, so a gateway's 302 is seen as one.
public struct ServerCapabilityProber: Sendable {
    public let transport: HTTPTransport
    /// Turns a translation key and its arguments into the text shown to the user.
    private let translate: @Sendable (String, [String]) -> String

    /// [translate] defaults to the app's bundled catalog; tests pass their own.
    public init(
        transport: HTTPTransport = URLSessionTransport.shared,
        translate: (@Sendable (String, [String]) -> String)? = nil
    ) {
        self.transport = transport
        self.translate = translate ?? { BundledCatalog.shared.string($0, $1) }
    }

    /// Throws for an invalid address (a `KondisError`) and when the server cannot be reached at all, so the
    /// address can be corrected; every answer the server does give becomes a [ServerCapability].
    public func probe(_ serverUrl: String) async throws -> ServerCapability {
        let api = try KondisAPI(root: serverUrl, transport: transport)
        let resource = api.root + "/api/v1"
        let capabilitiesUrl = try api.url("auth/capabilities")
        let (_, response) = try await transport.send(Self.get(capabilitiesUrl))
        switch response.statusCode {
        case 200:
            return await initialSetupRequired(api) ? .initialSetupRequired : .direct
        case 401:
            return try await capabilityFromChallenge(capabilitiesUrl, resource: resource, response: response)
        case 300 ..< 400:
            return .unsupportedGateway(reason: redirectReason(response))
        default:
            return .unsupportedGateway(reason: translate("external_auth_unexpected_status", ["\(response.statusCode)"]))
        }
    }

    private func capabilityFromChallenge(
        _ capabilitiesUrl: URL,
        resource: String,
        response: HTTPURLResponse
    ) async throws -> ServerCapability {
        let challenge = response.value(forHTTPHeaderField: "WWW-Authenticate")
        if let metadataUrl = challenge.flatMap(Self.resourceMetadataParameter),
           let metadata = try await fetch(ProtectedResourceMetadata.self, metadataUrl) {
            return try await capabilityFromResourceMetadata(metadata, resource: resource)
        }
        // Cloudflare Access documents its metadata at the origin's well-known paths, and a bare challenge
        // (`Bearer realm="Cloudflare Access"`) may not point there.
        guard let origin = Self.origin(of: capabilitiesUrl) else {
            return .unsupportedGateway(reason: translate("external_auth_no_metadata", []))
        }
        if let metadata = try await fetch(AuthorizationServerMetadata.self, origin + "/.well-known/oauth-authorization-server") {
            return capabilityFromAuthServerMetadata(metadata, resource: resource)
        }
        if let metadata = try await fetch(ProtectedResourceMetadata.self, origin + "/.well-known/oauth-protected-resource") {
            return try await capabilityFromResourceMetadata(metadata, resource: resource)
        }
        return .unsupportedGateway(reason: translate("external_auth_no_metadata", []))
    }

    private func capabilityFromResourceMetadata(
        _ metadata: ProtectedResourceMetadata,
        resource: String
    ) async throws -> ServerCapability {
        guard let issuer = metadata.authorizationServers.first else {
            return .unsupportedGateway(reason: translate("external_auth_no_authorization_server", []))
        }
        for candidate in Self.wellKnownCandidates(issuer) {
            if let authMetadata = try await fetch(AuthorizationServerMetadata.self, candidate) {
                return capabilityFromAuthServerMetadata(authMetadata, resource: resource, scopes: metadata.scopesSupported)
            }
        }
        return .unsupportedGateway(reason: translate("external_auth_discovery_failed", [issuer]))
    }

    /// The resource is always the configured server's API, even when the metadata names a narrower path
    /// (such as the capabilities endpoint the challenge came from): the token must work for every call.
    private func capabilityFromAuthServerMetadata(
        _ metadata: AuthorizationServerMetadata,
        resource: String,
        scopes: [String] = []
    ) -> ServerCapability {
        .externalOAuth(ExternalOAuthCapability(
            issuer: metadata.issuer,
            authorizationEndpoint: metadata.authorizationEndpoint,
            tokenEndpoint: metadata.tokenEndpoint,
            registrationEndpoint: metadata.registrationEndpoint,
            resource: resource,
            scopes: scopes.isEmpty ? metadata.scopesSupported : scopes,
            revocationEndpoint: metadata.revocationEndpoint
        ))
    }

    /// The decoded JSON at [url], or nil when it is missing, unreachable or not that document. Only
    /// cancellation is rethrown.
    private func fetch<T: Decodable>(_: T.Type, _ url: String) async throws -> T? {
        guard let target = URL(string: url) else { return nil }
        do {
            let (data, response) = try await transport.send(Self.get(target))
            guard (200 ..< 300).contains(response.statusCode) else { return nil }
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            if isCancellation(error) { throw error }
            return nil
        }
    }

    private func initialSetupRequired(_ api: KondisAPI) async -> Bool {
        struct SetupStatus: Decodable {
            var setupRequired: Bool
            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                setupRequired = try c.decode(.setupRequired, or: false)
            }

            enum CodingKeys: String, CodingKey { case setupRequired }
        }
        guard let url = try? api.url("auth/setup"),
              let status = try? await fetch(SetupStatus.self, url.absoluteString)
        else { return false }
        return status.setupRequired
    }

    private func redirectReason(_ response: HTTPURLResponse) -> String {
        if response.value(forHTTPHeaderField: "Location")?.contains("cloudflareaccess.com") == true {
            return translate("external_auth_cloudflare_login_redirect", [])
        }
        return translate("external_auth_login_redirect", ["\(response.statusCode)"])
    }

    /// A plain GET with no credentials and no Accept header, as the Android client sends it, so a gateway
    /// answers the probe as it would answer the app.
    private static func get(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        return request
    }

    /// The `resource_metadata="…"` parameter of a `WWW-Authenticate` challenge (RFC 9728 section 5.1).
    static func resourceMetadataParameter(_ challenge: String) -> String? {
        guard let start = challenge.range(of: "resource_metadata=\"") else { return nil }
        let rest = challenge[start.upperBound...]
        guard let end = rest.firstIndex(of: "\""), end > rest.startIndex else { return nil }
        return String(rest[..<end])
    }

    /// `scheme://host[:port]` of [url], without a trailing slash.
    static func origin(of url: URL) -> String? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = components.scheme, let host = components.percentEncodedHost, !host.isEmpty
        else { return nil }
        let bracketed = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        return "\(scheme)://\(bracketed)" + (components.port.map { ":\($0)" } ?? "")
    }

    /// Where an issuer's metadata may live: RFC 8414 puts the well-known segment between the origin and the
    /// issuer's path, and the OpenID Connect document is tried the same way. OpenID Connect itself puts it after the
    /// path, as Keycloak does.
    static func wellKnownCandidates(_ issuer: String) -> [String] {
        guard let url = URL(string: issuer), let origin = origin(of: url),
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return [] }
        let path = components.percentEncodedPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let beforePath = ["oauth-authorization-server", "openid-configuration"].map { suffix in
            origin + "/.well-known/\(suffix)" + (path.isEmpty ? "" : "/\(path)")
        }
        return path.isEmpty ? beforePath : beforePath + [origin + "/\(path)/.well-known/openid-configuration"]
    }
}

/// The bundled translation catalog, for text KondisCore builds itself, such as an unsupported gateway's
/// reason. On Apple platforms this is the app's `i18n` folder; without one, a key reads as itself.
enum BundledCatalog {
    static let shared: Translations = {
        guard let directory = Bundle.main.url(forResource: "i18n", withExtension: nil) else {
            return Translations(locale: "en", strings: [:], fallback: [:])
        }
        return Translations(directory: directory, preferredLanguages: Locale.preferredLanguages)
    }()
}
