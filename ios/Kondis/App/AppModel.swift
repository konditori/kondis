import Foundation
import KondisCore
import Observation
import OSLog

/// Where the sign-in screen stands. A server is probed once, before any credentials are sent, to see whether
/// it is reachable directly or sits behind a perimeter OAuth/OIDC gateway.
enum LoginStage: Equatable {
    case enteringServer
    case checkingServer
    /// No gateway; sign in with a Kondis email and password.
    case directReady(serverUrl: String)
    /// The server is uninitialized; setup must be completed in the web app first.
    case initialSetupRequired(serverUrl: String)
    /// A gateway protects this server; sign in through the browser first.
    case oauthReady(serverUrl: String, capability: ExternalOAuthCapability)
    /// The browser sign-in succeeded; a Kondis email and password are still required.
    case oauthSignedIn(serverUrl: String)
    /// A gateway is present but this app cannot complete its login.
    case unsupportedGateway(serverUrl: String, reason: String)

    var serverUrl: String? {
        switch self {
        case let .directReady(url), let .initialSetupRequired(url), let .oauthReady(url, _), let .oauthSignedIn(url),
             let .unsupportedGateway(url, _): url
        case .enteringServer, .checkingServer: nil
        }
    }
}

nonisolated let appLog = Logger(subsystem: "org.kondis.app", category: "app")

/// Logs a failure the app recovers from. Cancellation is not a failure and is not logged.
nonisolated func logFailure(_ message: String, _ error: Error, logger: Logger = appLog) {
    guard !isCancellation(error) else { return }
    logger.warning("\(message, privacy: .public): \(errorReason(error), privacy: .public)")
}

/// The signed-in session and app-wide settings, shared by every screen through the environment.
@Observable
final class AppModel {
    /// The one instance: screens get it from the environment, background work (uploads, sync) from here.
    static let shared = AppModel()

    private(set) var settings: AppSettings
    private(set) var loginStage: LoginStage = .enteringServer
    private(set) var loginError: String?

    let store: SettingsStore
    let externalAuth: ExternalAuthManager
    let recording: RecordingManager
    private let prober: ServerCapabilityProber
    private let transport: HTTPTransport

    init(
        store: SettingsStore = .shared,
        externalAuth: ExternalAuthManager = .shared,
        recording: RecordingManager = .shared,
        prober: ServerCapabilityProber = ServerCapabilityProber(translate: { AppTranslations.shared.string($0, $1) }),
        transport: HTTPTransport = URLSessionTransport.shared
    ) {
        self.store = store
        self.externalAuth = externalAuth
        self.recording = recording
        self.prober = prober
        self.transport = transport
        settings = store.load()
    }

    var units: UnitSystem { settings.unitSystem }
    var accountId: String? { settings.accountId }
    var isAdmin: Bool { settings.isAdmin }
    var isSignedIn: Bool { settings.accessToken != nil }
    var reauthorizationRequired: Bool { externalAuth.reauthorizationRequired }

    /// The API of the signed-in server with the current credentials, including a fresh gateway token when
    /// the server sits behind one. Screens call this for every request.
    func api() async throws -> KondisAPI {
        let external = await externalAuth.freshAccessTokenOrNil()
        return try KondisAPI(
            root: settings.serverUrl,
            accessToken: settings.accessToken,
            externalAccessToken: external,
            transport: transport
        )
    }

    func reload() { settings = store.load() }

    /// Checks the stored session on launch: refreshes the account's role and units, and signs out when the
    /// server no longer knows the token.
    func start() async {
        guard settings.accessToken != nil else { return }
        do {
            let user = try await api().me()
            store.setAccount(id: user.id, role: user.role)
            await syncUnits(accountUnits: user.unitSystem)
        } catch {
            logFailure("Could not load the signed-in account", error)
            if isHTTPStatus(error, [401, 403, 404]) { endSession() }
        }
        reload()
    }

    /// Units follow the account on every device. A choice made here that never reached the account is sent
    /// first; otherwise the account's units replace this device's.
    private func syncUnits(accountUnits: String?) async {
        guard let pending = store.pendingUnitSystem() else {
            store.adoptAccountUnitSystem(accountUnits)
            return
        }
        do {
            try await api().updateMe(["unitSystem": .string(pending.account)])
            store.setUnitSystem(pending)
        } catch {
            logFailure("Could not send the unit system to the account", error)
        }
    }

    /// Saves the units here at once, then to the account so every device follows. Offline the choice stays
    /// marked unsent and goes to the account the next time the app reaches it.
    func setUnits(_ units: UnitSystem) async {
        store.setUnitSystem(units, pending: true)
        reload()
        guard isSignedIn else { return }
        do {
            try await api().updateMe(["unitSystem": .string(units.account)])
            store.setUnitSystem(units)
        } catch {
            logFailure("Could not send the unit system to the account", error)
        }
    }

    /// Probes [rawUrl] without sending any credentials, then moves the sign-in screen on.
    func checkServer(_ rawUrl: String) async {
        loginError = nil
        loginStage = .checkingServer
        do {
            try store.setServerUrl(rawUrl)
            reload()
            let serverUrl = settings.serverUrl
            switch try await prober.probe(serverUrl) {
            case .direct: loginStage = .directReady(serverUrl: serverUrl)
            case .initialSetupRequired: loginStage = .initialSetupRequired(serverUrl: serverUrl)
            case let .externalOAuth(capability):
                loginStage = .oauthReady(serverUrl: serverUrl, capability: capability)
                await startExternalAuth()
            case let .unsupportedGateway(reason):
                loginStage = .unsupportedGateway(serverUrl: serverUrl, reason: reason)
            }
        } catch {
            logFailure("Could not check the server", error)
            loginError = (error as? KondisError)?.message ?? tr("server_unreachable_reason", errorReason(error))
            loginStage = .enteringServer
        }
    }

    /// Runs the browser sign-in for the detected gateway.
    func startExternalAuth() async {
        guard case let .oauthReady(serverUrl, capability) = loginStage else { return }
        loginError = nil
        switch await externalAuth.authorize(capability) {
        case .success: loginStage = .oauthSignedIn(serverUrl: serverUrl)
        case let .failure(message): loginError = message
        }
    }

    func login(email: String, password: String) async {
        loginError = nil
        do {
            if let serverUrl = loginStage.serverUrl { try store.setServerUrl(serverUrl) }
            reload()
            let response = try await api().login(LoginRequest(
                email: email.trimmingCharacters(in: .whitespacesAndNewlines),
                password: password
            ))
            // A session can also end without signing out, when it expires or the server address changes.
            ImageLoader.shared.clear()
            store.setSession(token: response.accessToken, accountId: response.user.id, role: response.user.role)
            store.adoptAccountUnitSystem(response.user.unitSystem)
            externalAuth.reauthorizationRequired = false
            loginStage = .enteringServer
            reload()
        } catch {
            logFailure("Could not sign in", error)
            if let http = error as? HTTPError, (300 ..< 400).contains(http.status) {
                loginError = tr("login_redirected")
            } else {
                loginError = tr("login_failed_reason", errorReason(error))
            }
        }
    }

    /// Forgets the Kondis session, and what it left that whoever signs in next must not see.
    private func endSession() {
        store.setAccessToken(nil)
        StrengthNotifications.shared.cancel()
        TakeoutImportModel.forgetAccount()
    }

    func signOut() async {
        do {
            try await api().logout()
        } catch {
            logFailure("Could not sign out on the server", error)
        }
        endSession()
        ImageLoader.shared.clear()
        await externalAuth.signOut()
        loginStage = .enteringServer
        reload()
    }
}
