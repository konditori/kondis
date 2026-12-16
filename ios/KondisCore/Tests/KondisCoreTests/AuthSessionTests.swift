import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// An in-memory secret slot.
final class MemoryAuthStorage: ExternalAuthStorage, @unchecked Sendable {
    private let lock = NSLock()
    private var value: String?

    init(_ value: String? = nil) { self.value = value }

    func read() -> String? {
        lock.lock(); defer { lock.unlock() }
        return value
    }

    func write(_ value: String?) {
        lock.lock(); self.value = value; lock.unlock()
    }
}

private let start = Date(timeIntervalSince1970: 1_800_000_000)

private func storage(_ state: ExternalAuthState) throws -> MemoryAuthStorage {
    MemoryAuthStorage(String(decoding: try JSONEncoder().encode(state), as: UTF8.self))
}

struct AuthSessionTests {
    @Test func signInRegistersAuthorizesAndStoresTheSession() async throws {
        let transport = RoutedTransport([
            "/register": .init(status: 201, body: #"{"client_id":"c1"}"#),
            "/token": .init(status: 200, body: #"{"access_token":"at","expires_in":3600,"refresh_token":"rt"}"#),
        ])
        let slot = MemoryAuthStorage()
        let session = ExternalAuthSession(storage: slot, transport: transport, now: { start })

        let request = try await session.prepareAuthorization(testCapability)
        #expect(request.clientId == "c1")
        let registration = String(decoding: transport.requests(to: "/register").first?.httpBody ?? Data(), as: UTF8.self)
        #expect(registration.contains(#""client_uri":"https://kondis.example/""#))

        let callback = try #require(URL(string: "\(OAuthRedirect.uri)?code=xyz&state=\(request.state)"))
        try await session.completeAuthorization(request, callback: callback)

        let state = try #require(await session.currentState())
        #expect(state.clientId == "c1")
        #expect(state.accessToken == "at")
        #expect(state.refreshToken == "rt")
        #expect(state.accessTokenExpiresAt == start.addingTimeInterval(3600))
        #expect(state.capability == testCapability)
        #expect(await session.freshAccessToken() == .token("at"))
        #expect(transport.requests(to: "/token").count == 1)
    }

    @Test func aProviderWithoutRegistrationIsRefused() async {
        var capability = testCapability
        capability.registrationEndpoint = nil
        let session = ExternalAuthSession(storage: MemoryAuthStorage(), transport: RoutedTransport())
        await #expect(throws: ExternalAuthError.registrationNotSupported) {
            try await session.prepareAuthorization(capability)
        }
    }

    @Test func aForgedCallbackIsNotRedeemed() async throws {
        let transport = RoutedTransport()
        let slot = MemoryAuthStorage()
        let session = ExternalAuthSession(storage: slot, transport: transport)
        let request = AuthorizationRequest(capability: testCapability, clientId: "c1", state: "mine")
        let callback = try #require(URL(string: "\(OAuthRedirect.uri)?code=xyz&state=theirs"))
        await #expect(throws: ExternalAuthError.stateMismatch) {
            try await session.completeAuthorization(request, callback: callback)
        }
        #expect(transport.requests.isEmpty)
        #expect(slot.read() == nil)
    }

    @Test func noStoredStateMeansNoSession() async {
        let session = ExternalAuthSession(storage: MemoryAuthStorage(), transport: RoutedTransport())
        #expect(await session.freshAccessToken() == .noSession)
    }

    @Test func refreshesBeforeExpiryAndKeepsTheRefreshToken() async throws {
        let state = ExternalAuthState(
            capability: testCapability,
            clientId: "c1",
            accessToken: "old",
            accessTokenExpiresAt: start.addingTimeInterval(30),
            refreshToken: "rt"
        )
        let slot = try storage(state)
        let transport = RoutedTransport(["/token": .init(status: 200, body: #"{"access_token":"new","expires_in":600}"#)])
        let session = ExternalAuthSession(storage: slot, transport: transport, now: { start })

        #expect(await session.freshAccessToken() == .token("new"))
        let fields = formFields(String(decoding: transport.requests.first?.httpBody ?? Data(), as: UTF8.self))
        #expect(fields == ["grant_type": "refresh_token", "refresh_token": "rt", "client_id": "c1"])
        let stored = try #require(await session.currentState())
        #expect(stored.accessToken == "new")
        #expect(stored.refreshToken == "rt")
        #expect(stored.accessTokenExpiresAt == start.addingTimeInterval(600))
    }

    @Test func aTokenWellBeforeExpiryIsUsedAsIs() async throws {
        let state = ExternalAuthState(
            capability: testCapability,
            clientId: "c1",
            accessToken: "at",
            accessTokenExpiresAt: start.addingTimeInterval(120),
            refreshToken: "rt"
        )
        let transport = RoutedTransport()
        let session = ExternalAuthSession(storage: try storage(state), transport: transport, now: { start })
        #expect(await session.freshAccessToken() == .token("at"))
        #expect(transport.requests.isEmpty)
    }

    @Test func concurrentCallersShareOneRefresh() async throws {
        let state = ExternalAuthState(
            capability: testCapability,
            clientId: "c1",
            accessToken: "old",
            accessTokenExpiresAt: start,
            refreshToken: "rt"
        )
        let transport = RoutedTransport(["/token": .init(status: 200, body: #"{"access_token":"new","expires_in":600}"#)])
        transport.delay = .milliseconds(100)
        let session = ExternalAuthSession(storage: try storage(state), transport: transport, now: { start })

        let results = await withTaskGroup(of: FreshTokenResult.self) { group in
            for _ in 0 ..< 8 { group.addTask { await session.freshAccessToken() } }
            var results: [FreshTokenResult] = []
            for await result in group { results.append(result) }
            return results
        }
        #expect(results == Array(repeating: .token("new"), count: 8))
        #expect(transport.requests(to: "/token").count == 1)
    }

    @Test func aRefusedRefreshRequiresSigningInAgain() async throws {
        let state = ExternalAuthState(
            capability: testCapability,
            clientId: "c1",
            accessToken: "old",
            accessTokenExpiresAt: start.addingTimeInterval(-10),
            refreshToken: "rt"
        )
        let transport = RoutedTransport(["/token": .init(status: 400, body: #"{"error":"invalid_grant"}"#)])
        let session = ExternalAuthSession(storage: try storage(state), transport: transport, now: { start })
        guard case .reauthorizationRequired = await session.freshAccessToken() else {
            Issue.record("Expected reauthorization")
            return
        }
    }

    @Test func anExpiredTokenWithoutARefreshTokenRequiresSigningInAgain() async throws {
        let state = ExternalAuthState(
            capability: testCapability,
            clientId: "c1",
            accessToken: "old",
            accessTokenExpiresAt: start.addingTimeInterval(-10)
        )
        let session = ExternalAuthSession(storage: try storage(state), transport: RoutedTransport(), now: { start })
        guard case .reauthorizationRequired = await session.freshAccessToken() else {
            Issue.record("Expected reauthorization")
            return
        }
    }

    @Test func aTemporaryFailureIsNotPermanent() async throws {
        let state = ExternalAuthState(
            capability: testCapability,
            clientId: "c1",
            accessToken: "old",
            accessTokenExpiresAt: start.addingTimeInterval(-10),
            refreshToken: "rt"
        )
        let transport = RoutedTransport()
        transport.failure = URLError(.notConnectedToInternet)
        let session = ExternalAuthSession(storage: try storage(state), transport: transport, now: { start })
        guard case .unavailable = await session.freshAccessToken() else {
            Issue.record("Expected a temporary failure")
            return
        }
        // A 503 with an OAuth error is still temporary.
        transport.failure = nil
        transport.queue("/token", [.init(status: 503, body: #"{"error":"temporarily_unavailable"}"#)])
        guard case .unavailable = await session.freshAccessToken() else {
            Issue.record("Expected a temporary failure")
            return
        }
        #expect(await session.currentState() == state)
    }

    @Test func aFailedRefreshStillUsesATokenThatHasNotExpiredYet() async throws {
        let state = ExternalAuthState(
            capability: testCapability,
            clientId: "c1",
            accessToken: "old",
            accessTokenExpiresAt: start.addingTimeInterval(30),
            refreshToken: "rt"
        )
        let transport = RoutedTransport()
        transport.failure = URLError(.timedOut)
        let session = ExternalAuthSession(storage: try storage(state), transport: transport, now: { start })
        #expect(await session.freshAccessToken() == .token("old"))
    }

    @Test func signOutDuringARefreshIsNotUndone() async throws {
        let state = ExternalAuthState(
            capability: testCapability,
            clientId: "c1",
            accessToken: "old",
            accessTokenExpiresAt: start,
            refreshToken: "rt"
        )
        let slot = try storage(state)
        let transport = RoutedTransport(["/token": .init(status: 200, body: #"{"access_token":"new"}"#)])
        transport.delay = .milliseconds(100)
        let session = ExternalAuthSession(storage: slot, transport: transport, now: { start })
        async let refreshed = session.freshAccessToken()
        try await Task.sleep(for: .milliseconds(20))
        _ = await session.signOut()
        #expect(await refreshed == .noSession)
        #expect(slot.read() == nil)
    }

    @Test func signOutForgetsTheSessionAndRevokesTheRefreshToken() async throws {
        let state = ExternalAuthState(capability: testCapability, clientId: "c1", accessToken: "at", refreshToken: "rt")
        let slot = try storage(state)
        let transport = RoutedTransport(["/revoke": .init(status: 200)])
        let session = ExternalAuthSession(storage: slot, transport: transport)

        let old = try #require(await session.signOut())
        #expect(slot.read() == nil)
        try await session.revoke(old)
        let sent = try #require(transport.requests(to: "/revoke").first)
        let fields = formFields(String(decoding: sent.httpBody ?? Data(), as: UTF8.self))
        #expect(fields == ["token": "rt", "token_type_hint": "refresh_token", "client_id": "c1"])
    }

    @Test func revocationIsSkippedWithoutAnEndpoint() async throws {
        var capability = testCapability
        capability.revocationEndpoint = nil
        let transport = RoutedTransport()
        let session = ExternalAuthSession(storage: MemoryAuthStorage(), transport: transport)
        try await session.revoke(ExternalAuthState(capability: capability, clientId: "c1", refreshToken: "rt"))
        #expect(transport.requests.isEmpty)
    }

    @Test func aTokenWithoutExpiryIsUsedUntilRefused() {
        let state = ExternalAuthState(capability: testCapability, clientId: "c", accessToken: "at")
        #expect(!state.needsRefresh(now: start))
        #expect(ExternalAuthState(capability: testCapability, clientId: "c").needsRefresh(now: start))
    }

    @Test func clientUriIsTheServerOrigin() {
        #expect(ExternalAuthSession.clientUri("https://kondis.example/api/v1") == "https://kondis.example/")
        #expect(ExternalAuthSession.clientUri("http://192.168.1.10:2293/api/v1") == "http://192.168.1.10:2293/")
    }
}
