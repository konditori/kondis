import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// Answers each request by its URL path, like the Android tests' MockWebServer dispatcher, and remembers
/// what it was sent. A path with no route answers 404.
final class RoutedTransport: HTTPTransport, @unchecked Sendable {
    struct Reply {
        var status: Int
        var body: String = ""
        var headers: [String: String] = [:]
    }

    private let lock = NSLock()
    private var routes: [String: [Reply]]
    private var _requests: [URLRequest] = []
    /// How long each answer takes, to let concurrent callers overlap.
    var delay: Duration?
    /// Thrown for every request instead of answering, as for an unreachable server.
    var failure: Error?

    /// [routes] maps a path to its reply; a path with several replies gives them in turn, then repeats the last.
    init(_ routes: [String: Reply] = [:]) {
        self.routes = routes.mapValues { [$0] }
    }

    func queue(_ path: String, _ replies: [Reply]) {
        lock.lock(); routes[path] = replies; lock.unlock()
    }

    var requests: [URLRequest] {
        lock.lock(); defer { lock.unlock() }
        return _requests
    }

    func requests(to path: String) -> [URLRequest] { requests.filter { $0.url?.path == path } }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let reply = record(request)
        if let delay { try await Task.sleep(for: delay) }
        if let failure { throw failure }
        let response = HTTPURLResponse(
            url: request.url ?? URL(fileURLWithPath: "/"),
            statusCode: reply.status,
            httpVersion: nil,
            headerFields: reply.headers
        )
        guard let response else { throw URLError(.badServerResponse) }
        return (Data(reply.body.utf8), response)
    }

    private func record(_ request: URLRequest) -> Reply {
        lock.lock(); defer { lock.unlock() }
        _requests.append(request)
        let path = request.url?.path ?? ""
        guard var replies = routes[path], let first = replies.first else { return Reply(status: 404) }
        if replies.count > 1 {
            replies.removeFirst()
            routes[path] = replies
        }
        return first
    }
}

/// Translations in tests read as the key followed by its arguments, so a test checks which message was chosen.
let keyTranslator: @Sendable (String, [String]) -> String = { key, arguments in
    ([key] + arguments).joined(separator: "|")
}

struct AuthServerCapabilityProberTests {
    private let root = "https://kondis.example"
    private let issuer = "https://kondis.example/"

    private func prober(_ transport: RoutedTransport) -> ServerCapabilityProber {
        ServerCapabilityProber(transport: transport, translate: keyTranslator)
    }

    @Test func cleanOKMeansDirectSignIn() async throws {
        let transport = RoutedTransport([
            "/api/v1/auth/capabilities": .init(status: 200, body: #"{"direct":true}"#),
            "/api/v1/auth/setup": .init(status: 200, body: #"{"setupRequired":false}"#),
        ])
        #expect(try await prober(transport).probe(root) == .direct)
        let probe = try #require(transport.requests.first)
        #expect(probe.url?.absoluteString == "https://kondis.example/api/v1/auth/capabilities")
        #expect(probe.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(probe.value(forHTTPHeaderField: "X-Kondis-Authorization") == nil)
    }

    @Test func reportsWhenTheServerStillNeedsInitialSetup() async throws {
        let transport = RoutedTransport([
            "/api/v1/auth/capabilities": .init(status: 200, body: #"{"direct":true}"#),
            "/api/v1/auth/setup": .init(status: 200, body: #"{"setupRequired":true}"#),
        ])
        #expect(try await prober(transport).probe(root) == .initialSetupRequired)
    }

    @Test func aFailingSetupCheckStillMeansDirect() async throws {
        let transport = RoutedTransport(["/api/v1/auth/capabilities": .init(status: 200, body: "{}")])
        #expect(try await prober(transport).probe(root) == .direct)
    }

    @Test func pathSpecificResourceMetadataStillRequestsATokenForTheConfiguredServer() async throws {
        let transport = RoutedTransport([
            "/api/v1/auth/capabilities": .init(
                status: 401,
                headers: ["WWW-Authenticate": #"Bearer resource_metadata="https://kondis.example/.well-known/oauth-protected-resource""#]
            ),
            "/.well-known/oauth-protected-resource": .init(status: 200, body: """
            {"resource":"https://kondis.example/api/v1/auth/capabilities","authorization_servers":["\(issuer)"],\
            "scopes_supported":["profile"]}
            """),
            "/.well-known/oauth-authorization-server": .init(status: 200, body: """
            {"issuer":"\(issuer)","authorization_endpoint":"\(issuer)authorize","token_endpoint":"\(issuer)token",\
            "registration_endpoint":"\(issuer)register","revocation_endpoint":"\(issuer)revoke","scopes_supported":["openid"]}
            """),
        ])
        guard case let .externalOAuth(capability) = try await prober(transport).probe(root) else {
            Issue.record("Expected an OAuth gateway")
            return
        }
        #expect(capability.resource == "https://kondis.example/api/v1")
        #expect(capability.scopes == ["profile"])
        #expect(capability.registrationEndpoint == "\(issuer)register")
        #expect(capability.revocationEndpoint == "\(issuer)revoke")
    }

    @Test func aBare401FallsBackToTheCloudflareDocumentedWellKnownShape() async throws {
        let transport = RoutedTransport([
            "/api/v1/auth/capabilities": .init(status: 401, headers: ["WWW-Authenticate": #"Bearer realm="Cloudflare Access""#]),
            "/.well-known/oauth-authorization-server": .init(status: 200, body: """
            {"issuer":"\(issuer)","authorization_endpoint":"\(issuer)authorize","token_endpoint":"\(issuer)token"}
            """),
        ])
        guard case let .externalOAuth(capability) = try await prober(transport).probe(root) else {
            Issue.record("Expected an OAuth gateway")
            return
        }
        #expect(capability.issuer == issuer)
        #expect(capability.authorizationEndpoint == "\(issuer)authorize")
        #expect(capability.registrationEndpoint == nil)
        #expect(capability.scopes.isEmpty)
    }

    @Test func protectedResourceMetadataAtTheOriginIsTheLastFallback() async throws {
        let transport = RoutedTransport([
            "/api/v1/auth/capabilities": .init(status: 401),
            "/.well-known/oauth-protected-resource": .init(status: 200, body: """
            {"authorization_servers":["https://idp.example/tenant"]}
            """),
            "/.well-known/openid-configuration/tenant": .init(status: 200, body: """
            {"issuer":"https://idp.example/tenant","authorization_endpoint":"https://idp.example/tenant/authorize",\
            "token_endpoint":"https://idp.example/tenant/token","scopes_supported":["openid","offline_access"]}
            """),
        ])
        guard case let .externalOAuth(capability) = try await prober(transport).probe(root) else {
            Issue.record("Expected an OAuth gateway")
            return
        }
        #expect(capability.issuer == "https://idp.example/tenant")
        #expect(capability.scopes == ["openid", "offline_access"])
    }

    @Test func a401WithNoDiscoverableMetadataAnywhereIsAnUnsupportedGateway() async throws {
        let transport = RoutedTransport(["/api/v1/auth/capabilities": .init(status: 401)])
        #expect(try await prober(transport).probe(root) == .unsupportedGateway(reason: "external_auth_no_metadata"))
    }

    @Test func resourceMetadataWithoutAnAuthorizationServerIsUnsupported() async throws {
        let transport = RoutedTransport([
            "/api/v1/auth/capabilities": .init(status: 401),
            "/.well-known/oauth-protected-resource": .init(status: 200, body: #"{"authorization_servers":[]}"#),
        ])
        #expect(
            try await prober(transport).probe(root) == .unsupportedGateway(reason: "external_auth_no_authorization_server")
        )
    }

    @Test func anIssuerWithoutDiscoverableEndpointsIsNamed() async throws {
        let transport = RoutedTransport([
            "/api/v1/auth/capabilities": .init(status: 401),
            "/.well-known/oauth-protected-resource": .init(status: 200, body: #"{"authorization_servers":["https://idp.example"]}"#),
        ])
        #expect(
            try await prober(transport).probe(root)
                == .unsupportedGateway(reason: "external_auth_discovery_failed|https://idp.example")
        )
    }

    @Test func aRedirectToACloudflareAccessLoginPageNamesManagedOAuthAsTheFix() async throws {
        let transport = RoutedTransport([
            "/api/v1/auth/capabilities": .init(
                status: 302,
                headers: ["Location": "https://myteam.cloudflareaccess.com/cdn-cgi/access/login"]
            ),
        ])
        #expect(
            try await prober(transport).probe(root) == .unsupportedGateway(reason: "external_auth_cloudflare_login_redirect")
        )
    }

    @Test func aRedirectToAnUnrecognizedLoginPageIsReportedGenerically() async throws {
        let transport = RoutedTransport([
            "/api/v1/auth/capabilities": .init(status: 302, headers: ["Location": "https://sso.example.com/login"]),
        ])
        #expect(try await prober(transport).probe(root) == .unsupportedGateway(reason: "external_auth_login_redirect|302"))
    }

    @Test func anUnexpectedStatusIsReported() async throws {
        let transport = RoutedTransport(["/api/v1/auth/capabilities": .init(status: 500)])
        #expect(try await prober(transport).probe(root) == .unsupportedGateway(reason: "external_auth_unexpected_status|500"))
    }

    /// Unlike the Android prober, an unreachable server throws, so the sign-in screen keeps the address
    /// field open with the connection error under it.
    @Test func anUnreachableServerThrows() async {
        let transport = RoutedTransport()
        transport.failure = URLError(.cannotConnectToHost)
        await #expect(throws: URLError.self) { try await prober(transport).probe(root) }
    }

    @Test func anInvalidAddressThrows() async {
        await #expect(throws: KondisError.self) { try await prober(RoutedTransport()).probe("ftp://kondis.example") }
    }

    @Test func wellKnownCandidatesInsertTheSuffixBeforeTheIssuerPath() {
        #expect(ServerCapabilityProber.wellKnownCandidates("https://idp.example:8443/tenant/a/") == [
            "https://idp.example:8443/.well-known/oauth-authorization-server/tenant/a",
            "https://idp.example:8443/.well-known/openid-configuration/tenant/a",
        ])
        #expect(ServerCapabilityProber.wellKnownCandidates("https://idp.example") == [
            "https://idp.example/.well-known/oauth-authorization-server",
            "https://idp.example/.well-known/openid-configuration",
        ])
    }

    @Test func readsTheResourceMetadataParameter() {
        #expect(
            ServerCapabilityProber.resourceMetadataParameter(#"Bearer error="x", resource_metadata="https://a/b""#)
                == "https://a/b"
        )
        #expect(ServerCapabilityProber.resourceMetadataParameter(#"Bearer realm="Cloudflare Access""#) == nil)
    }
}
