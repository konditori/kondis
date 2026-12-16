import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// Registers the app as a public native client with an authorization server (RFC 7591), so any provider
/// with dynamic client registration works without an administrator configuring a client by hand.
public struct DynamicClientRegistrar: Sendable {
    public let transport: HTTPTransport

    public init(transport: HTTPTransport = URLSessionTransport.shared) {
        self.transport = transport
    }

    /// Registers [redirectUri] at [endpoint] and returns the issued `client_id`.
    public func register(endpoint: String, redirectUri: String, clientUri: String) async throws -> String {
        guard let url = URL(string: endpoint) else { throw KondisError("Invalid registration endpoint \(endpoint)") }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        request.httpBody = try encoder.encode(RegistrationRequestBody(redirectUris: [redirectUri], clientUri: clientUri))

        let (data, response) = try await transport.send(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            let error = try? JSONDecoder().decode(OAuthErrorBody.self, from: data)
            throw ExternalAuthError.registrationRejected(
                status: response.statusCode,
                message: error?.errorDescription ?? error?.error
            )
        }
        guard let registration = try? JSONDecoder().decode(RegistrationResponseBody.self, from: data),
              !registration.clientId.isEmpty
        else { throw ExternalAuthError.invalidRegistrationResponse }
        return registration.clientId
    }
}

private struct RegistrationRequestBody: Encodable {
    var redirectUris: [String]
    var clientName = "Kondis"
    var clientUri: String
    var applicationType = "native"
    var grantTypes = ["authorization_code"]
    var responseTypes = ["code"]
    var tokenEndpointAuthMethod = "none"

    enum CodingKeys: String, CodingKey {
        case redirectUris = "redirect_uris"
        case clientName = "client_name"
        case clientUri = "client_uri"
        case applicationType = "application_type"
        case grantTypes = "grant_types"
        case responseTypes = "response_types"
        case tokenEndpointAuthMethod = "token_endpoint_auth_method"
    }
}

private struct RegistrationResponseBody: Decodable {
    var clientId: String

    enum CodingKeys: String, CodingKey {
        case clientId = "client_id"
    }
}
