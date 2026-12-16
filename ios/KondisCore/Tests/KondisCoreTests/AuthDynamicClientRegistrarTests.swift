import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

struct AuthDynamicClientRegistrarTests {
    private let endpoint = "https://idp.example/registration"

    @Test func acceptsAPublicClientResponseWithoutSecretMetadata() async throws {
        let transport = RoutedTransport([
            "/registration": .init(status: 201, body: """
            {
              "client_id": "cloudflare-client",
              "redirect_uris": ["org.kondis.app://kondis.org/oauth-callback"],
              "token_endpoint_auth_method": "none"
            }
            """),
        ])
        let clientId = try await DynamicClientRegistrar(transport: transport).register(
            endpoint: endpoint,
            redirectUri: "org.kondis.app://kondis.org/oauth-callback",
            clientUri: "https://kondis.example/"
        )
        #expect(clientId == "cloudflare-client")

        let request = try #require(transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
        #expect(body.contains(#""redirect_uris":["org.kondis.app://kondis.org/oauth-callback"]"#))
        #expect(body.contains(#""client_name":"Kondis""#))
        #expect(body.contains(#""client_uri":"https://kondis.example/""#))
        #expect(body.contains(#""token_endpoint_auth_method":"none""#))
        #expect(body.contains(#""application_type":"native""#))
        #expect(body.contains(#""grant_types":["authorization_code"]"#))
        #expect(body.contains(#""response_types":["code"]"#))
    }

    @Test func surfacesTheAuthorizationServerRegistrationError() async {
        let transport = RoutedTransport([
            "/registration": .init(status: 400, body: """
            {
              "error": "invalid_client_metadata",
              "error_description": "redirect_uri is not allowed"
            }
            """),
        ])
        await #expect(throws: ExternalAuthError.registrationRejected(status: 400, message: "redirect_uri is not allowed")) {
            try await DynamicClientRegistrar(transport: transport).register(
                endpoint: endpoint,
                redirectUri: OAuthRedirect.uri,
                clientUri: "https://kondis.example/"
            )
        }
    }

    @Test func aRefusalWithoutABodyKeepsItsStatus() async {
        let transport = RoutedTransport(["/registration": .init(status: 403, body: "<html>Forbidden</html>")])
        await #expect(throws: ExternalAuthError.registrationRejected(status: 403, message: nil)) {
            try await DynamicClientRegistrar(transport: transport).register(
                endpoint: endpoint,
                redirectUri: OAuthRedirect.uri,
                clientUri: "https://kondis.example/"
            )
        }
    }

    @Test func aResponseWithoutAClientIdIsInvalid() async {
        let transport = RoutedTransport(["/registration": .init(status: 201, body: #"{"redirect_uris":[]}"#)])
        await #expect(throws: ExternalAuthError.invalidRegistrationResponse) {
            try await DynamicClientRegistrar(transport: transport).register(
                endpoint: endpoint,
                redirectUri: OAuthRedirect.uri,
                clientUri: "https://kondis.example/"
            )
        }
    }
}
