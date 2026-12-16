import Foundation
import OSLog
import Security

/// Secrets of the one signed-in session: the Kondis token and any perimeter OAuth/OIDC state. They stay on
/// this device (never in a backup or on another device) and are readable after the first unlock, so a
/// background upload can still authenticate.
nonisolated enum Keychain {
    private static let service = "org.kondis.app.session"

    static func string(_ account: String) -> String? {
        var query = baseQuery(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func set(_ value: String?, for account: String) {
        SecItemDelete(baseQuery(account) as CFDictionary)
        guard let value else { return }
        var query = baseQuery(account)
        query[kSecValueData as String] = Data(value.utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        // An app without an application identifier (an unsigned build) cannot use the keychain at all.
        if status != errSecSuccess { appLog.error("Could not save \(account, privacy: .public) to the keychain: \(status)") }
    }

    static func clearAll() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        SecItemDelete(query as CFDictionary)
    }

    private static func baseQuery(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }
}
