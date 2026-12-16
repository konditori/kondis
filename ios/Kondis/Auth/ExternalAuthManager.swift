import AuthenticationServices
import Foundation
import KondisCore
import Observation
import OSLog
import UIKit

enum AuthorizationOutcome: Equatable {
    case success
    case failure(String)
}

private let authLog = Logger(subsystem: "org.kondis.app", category: "auth")

/// The perimeter OAuth/OIDC session (for example Cloudflare Access Managed OAuth) of the signed-in server.
///
/// The browser step uses `ASWebAuthenticationSession`, never a web view: a web view would let the app read the
/// identity provider's page (and the password typed into it), the provider cannot tell it from a phishing
/// page, and many providers refuse to load in one. The system browser session shares the browser's cookies,
/// so someone already signed in to the provider is not asked again. Everything after the redirect (PKCE,
/// `state`, the code exchange, refresh and revocation) is `ExternalAuthSession` in KondisCore.
@Observable
final class ExternalAuthManager {
    static let shared = ExternalAuthManager()

    /// True once the gateway session expired or was revoked and the browser sign-in must be redone.
    var reauthorizationRequired = false

    private let session: ExternalAuthSession
    /// The browser session on screen and its presentation anchor (which the session holds only weakly),
    /// kept alive until it calls back.
    @ObservationIgnored private var browserSession: ASWebAuthenticationSession?
    @ObservationIgnored private var browserAnchor: KeyWindowAnchor?

    init(session: ExternalAuthSession = ExternalAuthSession(storage: KeychainExternalAuthStorage())) {
        self.session = session
    }

    /// A valid gateway access token, refreshed if needed; nil when the server has no gateway. Concurrent
    /// callers share one refresh. A refresh the provider refuses for good sets [reauthorizationRequired], which
    /// brings back the sign-in screen; a temporary failure (no network) just yields nil this time.
    func freshAccessTokenOrNil() async -> String? {
        // The grant is known to be dead; asking the token endpoint again on every request cannot help.
        guard !reauthorizationRequired else { return nil }
        switch await session.freshAccessToken() {
        case .noSession:
            return nil
        case let .token(token):
            return token
        case let .unavailable(reason):
            authLog.warning("Could not refresh the gateway access token: \(reason, privacy: .public)")
            return nil
        case let .reauthorizationRequired(reason):
            authLog.warning("The gateway session ended: \(reason, privacy: .public)")
            reauthorizationRequired = true
            return nil
        }
    }

    /// Runs the browser sign-in against [capability] and stores the session it yields.
    func authorize(_ capability: ExternalOAuthCapability) async -> AuthorizationOutcome {
        do {
            let request = try await session.prepareAuthorization(capability)
            let callback = try await openBrowser(try request.url())
            try await session.completeAuthorization(request, callback: callback)
            reauthorizationRequired = false
            return .success
        } catch {
            logFailure("The browser sign-in failed", error)
            return .failure(Self.message(for: error))
        }
    }

    /// Forgets the gateway session (and revokes it where the provider allows). Revocation runs on its own,
    /// so signing out never waits on the identity provider.
    func signOut() async {
        reauthorizationRequired = false
        guard let state = await session.signOut() else { return }
        let session = session
        Task {
            do {
                try await session.revoke(state)
            } catch {
                logFailure("Could not revoke the gateway session", error)
            }
        }
    }

    /// Shows the identity provider's page and returns the redirect it ends on.
    private func openBrowser(_ url: URL) async throws -> URL {
        let anchor = KeyWindowAnchor(window: Self.keyWindow())
        let callback = BrowserCallback()
        browserAnchor = anchor
        defer {
            browserSession = nil
            browserAnchor = nil
        }
        return try await withCheckedThrowingContinuation { continuation in
            callback.set(continuation)
            // AuthenticationServices may call back on its own queue, so this must not inherit the main actor.
            let completion: @Sendable (URL?, (any Error)?) -> Void = { url, error in
                if let url {
                    callback.resume(.success(url))
                } else {
                    callback.resume(.failure(error ?? ExternalAuthError.incomplete))
                }
            }
            let browser: ASWebAuthenticationSession
            if #available(iOS 17.4, *) {
                browser = ASWebAuthenticationSession(
                    url: url,
                    callback: .customScheme(OAuthRedirect.scheme),
                    completionHandler: completion
                )
            } else {
                browser = ASWebAuthenticationSession(
                    url: url,
                    callbackURLScheme: OAuthRedirect.scheme,
                    completionHandler: completion
                )
            }
            browser.presentationContextProvider = anchor
            // Share the browser's cookies, so a provider session the person already has is reused.
            browser.prefersEphemeralWebBrowserSession = false
            browserSession = browser
            if !browser.start() {
                callback.resume(.failure(BrowserSignInError.couldNotStart))
            }
        }
    }

    private static func keyWindow() -> UIWindow {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        if let window = scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? scenes.first?.windows.first {
            return window
        }
        if let scene = scenes.first { return UIWindow(windowScene: scene) }
        return UIWindow()
    }

    /// The translated message for a failed sign-in. A provider's own description is shown as written, as the
    /// Android client does.
    private static func message(for error: Error) -> String {
        if let browserError = error as? ASWebAuthenticationSessionError {
            return browserError.code == .canceledLogin
                ? tr("external_auth_cancelled")
                : tr("external_auth_browser_failed", errorReason(browserError))
        }
        if error is BrowserSignInError { return tr("external_auth_browser_failed", errorReason(error)) }
        guard let authError = error as? ExternalAuthError else {
            return tr("external_auth_failed_reason", errorReason(error))
        }
        switch authError {
        case .registrationNotSupported:
            return tr("external_auth_registration_unsupported")
        case let .registrationRejected(status, message):
            return message ?? tr("external_auth_registration_failed", status)
        case .invalidRegistrationResponse:
            return tr("external_auth_invalid_registration")
        case let .authorizationDenied(code, description):
            return description ?? tr("external_auth_denied", code)
        case .stateMismatch:
            return tr("external_auth_state_mismatch")
        case .incomplete:
            return tr("external_auth_incomplete")
        case let .tokenRejected(_, code, description):
            return description ?? code ?? tr("external_auth_token_failed")
        case .invalidTokenResponse:
            return tr("external_auth_token_failed")
        }
    }
}

/// The external auth state in the keychain, as one JSON value.
nonisolated struct KeychainExternalAuthStorage: ExternalAuthStorage {
    private static let account = "external_auth_state"

    func read() -> String? { Keychain.string(Self.account) }

    func write(_ value: String?) { Keychain.set(value, for: Self.account) }
}

nonisolated enum BrowserSignInError: Error, LocalizedError {
    case couldNotStart

    var errorDescription: String? { "The browser sign-in session could not start" }
}

/// Resumes the browser continuation once, whichever of the completion handler and a failed `start()` comes
/// first.
private final nonisolated class BrowserCallback: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<URL, any Error>?

    func set(_ continuation: CheckedContinuation<URL, any Error>) {
        lock.lock()
        self.continuation = continuation
        lock.unlock()
    }

    func resume(_ result: Result<URL, any Error>) {
        lock.lock()
        let continuation = continuation
        self.continuation = nil
        lock.unlock()
        continuation?.resume(with: result)
    }
}

/// Presents the browser sign-in over the app's key window, found on the main actor before the session starts.
private final nonisolated class KeyWindowAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let window: UIWindow

    init(window: UIWindow) {
        self.window = window
    }

    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window
    }
}
