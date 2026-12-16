import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

let testCapability = ExternalOAuthCapability(
    issuer: "https://idp.example/",
    authorizationEndpoint: "https://idp.example/authorize?tenant=a",
    tokenEndpoint: "https://idp.example/token",
    registrationEndpoint: "https://idp.example/register",
    resource: "https://kondis.example/api/v1",
    scopes: ["openid", "offline_access"],
    revocationEndpoint: "https://idp.example/revoke"
)

/// The query of [url] (or a form body) as a dictionary, decoded.
func formFields(_ encoded: String) -> [String: String] {
    var fields: [String: String] = [:]
    for pair in encoded.split(separator: "&") {
        let parts = pair.split(separator: "=", maxSplits: 1).map { String($0).removingPercentEncoding ?? String($0) }
        fields[parts[0]] = parts.count > 1 ? parts[1] : ""
    }
    return fields
}

struct AuthOAuthTests {
    @Test func sha256MatchesTheFIPSVectors() {
        func hex(_ text: String, portable: Bool) -> String {
            let data = Data(text.utf8)
            let digest = portable ? SHA256Hash.portableHash(data) : SHA256Hash.hash(data)
            return digest.map { String(format: "%02x", $0) }.joined()
        }
        for portable in [true, false] {
            #expect(hex("", portable: portable) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
            #expect(hex("abc", portable: portable) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
            #expect(
                hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", portable: portable)
                    == "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
            )
            #expect(
                hex(String(repeating: "a", count: 1000), portable: portable)
                    == "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3"
            )
        }
    }

    @Test func pkceChallengeMatchesTheRFC7636Example() {
        let pkce = PKCE(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        #expect(pkce.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        #expect(pkce.method == "S256")
    }

    @Test func generatedVerifiersAreLongURLSafeAndFresh() {
        let first = PKCE.generate()
        let second = PKCE.generate()
        #expect(first.verifier.count == 86)
        #expect(first.verifier != second.verifier)
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
        #expect(first.verifier.unicodeScalars.allSatisfy(allowed.contains))
    }

    @Test func authorizationURLCarriesPKCEStateAndTheResourceIndicator() throws {
        let request = AuthorizationRequest(
            capability: testCapability,
            clientId: "client 1",
            state: "s1",
            nonce: "n1",
            pkce: PKCE(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        )
        let url = try request.url()
        #expect(url.absoluteString.hasPrefix("https://idp.example/authorize?tenant=a&"))
        let fields = formFields(try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQuery))
        #expect(fields["tenant"] == "a")
        #expect(fields["response_type"] == "code")
        #expect(fields["client_id"] == "client 1")
        #expect(fields["redirect_uri"] == "org.kondis.app://kondis.org/oauth-callback")
        #expect(fields["state"] == "s1")
        #expect(fields["nonce"] == "n1")
        #expect(fields["scope"] == "openid offline_access")
        #expect(fields["code_challenge"] == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        #expect(fields["code_challenge_method"] == "S256")
        #expect(fields["resource"] == "https://kondis.example/api/v1")
        // Encoded strictly, so a form decoder cannot read a + as a space.
        #expect(url.absoluteString.contains("client_id=client%201"))
        #expect(url.absoluteString.contains("redirect_uri=org.kondis.app%3A%2F%2Fkondis.org%2Foauth-callback"))
    }

    @Test func noScopeIsSentWhenTheProviderListsNone() throws {
        var capability = testCapability
        capability.scopes = []
        let url = try AuthorizationRequest(capability: capability, clientId: "c").url()
        #expect(!url.absoluteString.contains("scope="))
    }

    @Test func callbackGivesTheCodeOnlyForThisRequestsState() throws {
        let request = AuthorizationRequest(capability: testCapability, clientId: "c", state: "expected")
        let callback = try #require(URL(string: "org.kondis.app://kondis.org/oauth-callback?code=abc%2B1&state=expected"))
        #expect(try request.code(from: callback) == "abc+1")

        let forged = try #require(URL(string: "org.kondis.app://kondis.org/oauth-callback?code=abc&state=other"))
        #expect(throws: ExternalAuthError.stateMismatch) { try request.code(from: forged) }

        let missingState = try #require(URL(string: "org.kondis.app://kondis.org/oauth-callback?code=abc"))
        #expect(throws: ExternalAuthError.stateMismatch) { try request.code(from: missingState) }

        let noCode = try #require(URL(string: "org.kondis.app://kondis.org/oauth-callback?state=expected"))
        #expect(throws: ExternalAuthError.incomplete) { try request.code(from: noCode) }
    }

    @Test func callbackErrorsCarryTheProvidersDescription() throws {
        let request = AuthorizationRequest(capability: testCapability, clientId: "c", state: "s")
        let denied = try #require(URL(
            string: "org.kondis.app://kondis.org/oauth-callback?error=access_denied&error_description=Not%20allowed&state=s"
        ))
        #expect(throws: ExternalAuthError.authorizationDenied(code: "access_denied", description: "Not allowed")) {
            try request.code(from: denied)
        }
    }

    @Test func codeExchangeSendsTheVerifierAsAPublicClient() async throws {
        let transport = RoutedTransport([
            "/token": .init(status: 200, body: """
            {"access_token":"at","token_type":"Bearer","expires_in":"3600","refresh_token":"rt"}
            """),
        ])
        let request = AuthorizationRequest(capability: testCapability, clientId: "c1", pkce: PKCE(verifier: "v1"))
        let response = try await OAuthTokenClient(transport: transport).exchange(code: "code+1", request: request)
        #expect(response == TokenResponse(accessToken: "at", tokenType: "Bearer", expiresIn: 3600, refreshToken: "rt"))

        let sent = try #require(transport.requests.first)
        #expect(sent.httpMethod == "POST")
        #expect(sent.value(forHTTPHeaderField: "Content-Type") == "application/x-www-form-urlencoded")
        let fields = formFields(String(decoding: sent.httpBody ?? Data(), as: UTF8.self))
        #expect(fields == [
            "grant_type": "authorization_code",
            "code": "code+1",
            "redirect_uri": OAuthRedirect.uri,
            "client_id": "c1",
            "code_verifier": "v1",
        ])
    }

    @Test func tokenErrorsKeepTheOAuthErrorCode() async {
        let transport = RoutedTransport([
            "/token": .init(status: 400, body: #"{"error":"invalid_grant","error_description":"Code expired"}"#),
        ])
        let request = AuthorizationRequest(capability: testCapability, clientId: "c1")
        await #expect(throws: ExternalAuthError.tokenRejected(status: 400, code: "invalid_grant", description: "Code expired")) {
            try await OAuthTokenClient(transport: transport).exchange(code: "x", request: request)
        }
    }

    @Test func onlyAnOAuthErrorBelow500IsPermanent() {
        #expect(ExternalAuthError.tokenRejected(status: 400, code: "invalid_grant", description: nil).isPermanentTokenFailure)
        #expect(!ExternalAuthError.tokenRejected(status: 503, code: "temporarily_unavailable", description: nil)
            .isPermanentTokenFailure)
        #expect(!ExternalAuthError.tokenRejected(status: 502, code: nil, description: nil).isPermanentTokenFailure)
        #expect(!ExternalAuthError.invalidTokenResponse.isPermanentTokenFailure)
    }

    @Test func aTokenResponseWithoutAnAccessTokenIsInvalid() async {
        let transport = RoutedTransport(["/token": .init(status: 200, body: #"{"token_type":"Bearer"}"#)])
        await #expect(throws: ExternalAuthError.invalidTokenResponse) {
            try await OAuthTokenClient(transport: transport).refresh(
                refreshToken: "rt",
                clientId: "c",
                tokenEndpoint: "https://idp.example/token"
            )
        }
    }
}
