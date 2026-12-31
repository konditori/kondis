import Foundation
import KondisCore

nonisolated struct AppSettings: Equatable, Sendable {
    var serverUrl = ""
    var unitSystem: UnitSystem = .metric
    var accessToken: String?
    var accountId: String?
    var role: String?

    /// Identifies the signed-in account across servers, for caches that must not mix accounts.
    var accountKey: String? { accountId.map { "\(serverUrl)|\($0)" } }
    var isAdmin: Bool { role == "admin" }
}

/// Non-sensitive settings (server URL, units, account id and role) live in UserDefaults; the Kondis session
/// token lives in the keychain, as the Android client keeps it in encrypted preferences.
final nonisolated class SettingsStore: @unchecked Sendable {
    static let shared = SettingsStore()

    private let defaults: UserDefaults
    private enum Key {
        static let serverUrl = "server_url"
        static let unitSystem = "unit_system"
        static let unitSystemPending = "unit_system_pending"
        static let accountId = "account_id"
        static let accountRole = "account_role"
        static let token = "kondis_token"
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func load() -> AppSettings {
        let serverUrl = defaults.string(forKey: Key.serverUrl)
        return AppSettings(
            serverUrl: serverUrl ?? "",
            unitSystem: defaults.string(forKey: Key.unitSystem).flatMap(UnitSystem.init(rawValue:)) ?? .metric,
            // The keychain outlives the app: after it was deleted and installed again, a token without a server
            // is left from before.
            accessToken: serverUrl == nil ? nil : Keychain.string(Key.token),
            accountId: defaults.string(forKey: Key.accountId),
            role: defaults.string(forKey: Key.accountRole)
        )
    }

    /// Saves the normalized address. A different server ends the session on the old one, and the first one after an
    /// install ends any left in the keychain.
    func setServerUrl(_ raw: String) throws {
        let normalized = try ServerURL.normalize(raw)
        if defaults.string(forKey: Key.serverUrl) != normalized {
            defaults.removeObject(forKey: Key.accountId)
            defaults.removeObject(forKey: Key.accountRole)
            Keychain.clearAll()
        }
        defaults.set(normalized, forKey: Key.serverUrl)
    }

    /// Saves the units on this device. [pending] marks a choice the account has not heard of yet, so the
    /// account's older value cannot replace it before it is sent.
    func setUnitSystem(_ units: UnitSystem, pending: Bool = false) {
        defaults.set(units.rawValue, forKey: Key.unitSystem)
        if pending { defaults.set(true, forKey: Key.unitSystemPending) } else {
            defaults.removeObject(forKey: Key.unitSystemPending)
        }
    }

    /// The units chosen here and not yet saved to the account, if any.
    func pendingUnitSystem() -> UnitSystem? {
        guard defaults.bool(forKey: Key.unitSystemPending) else { return nil }
        return defaults.string(forKey: Key.unitSystem).flatMap(UnitSystem.init(rawValue:))
    }

    /// Takes the account's units ("metric" or "imperial"), unless a choice made here is still unsent.
    func adoptAccountUnitSystem(_ value: String?) {
        guard let units = UnitSystem.fromAccount(value), !defaults.bool(forKey: Key.unitSystemPending) else { return }
        defaults.set(units.rawValue, forKey: Key.unitSystem)
    }

    /// Clears or replaces only the Kondis session; any external OAuth session is left alone.
    func setAccessToken(_ token: String?) {
        Keychain.set(token, for: Key.token)
        if token == nil {
            defaults.removeObject(forKey: Key.accountId)
            defaults.removeObject(forKey: Key.accountRole)
        }
    }

    func setSession(token: String, accountId: String, role: String) {
        Keychain.set(token, for: Key.token)
        setAccount(id: accountId, role: role)
    }

    #if DEBUG
        /// Forgets everything this app stored, so UI tests start signed out (`-kondis-reset` launch argument).
        func resetForTesting() {
            if let domain = Bundle.main.bundleIdentifier { defaults.removePersistentDomain(forName: domain) }
            Keychain.clearAll()
            if let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
                try? FileManager.default.removeItem(at: support.appendingPathComponent("Kondis", isDirectory: true))
            }
        }
    #endif

    func setAccount(id: String, role: String) {
        defaults.set(id, forKey: Key.accountId)
        defaults.set(role, forKey: Key.accountRole)
    }
}
