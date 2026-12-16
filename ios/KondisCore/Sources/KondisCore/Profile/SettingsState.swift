import Foundation

/// What the settings screen shows about the server, as the Android client's SettingsUiState.
public struct SettingsUiState: Hashable, Sendable {
    public var serverUrl: String
    public var accessToken: String?
    public var accountId: String?
    public var serverUrlDraft: String
    public var checking: Bool
    public var message: SettingsMessage?

    public init(
        serverUrl: String = "",
        accessToken: String? = nil,
        accountId: String? = nil,
        serverUrlDraft: String? = nil,
        checking: Bool = false,
        message: SettingsMessage? = nil
    ) {
        self.serverUrl = serverUrl
        self.accessToken = accessToken
        self.accountId = accountId
        self.serverUrlDraft = serverUrlDraft ?? serverUrl
        self.checking = checking
        self.message = message
    }

    /// A session (or a remembered account) ties the app to its server: the address is fixed until sign-out,
    /// since a different server ends the session.
    public var serverActive: Bool { accessToken != nil || accountId != nil }
}

/// The outcome of testing the connection.
public enum SettingsMessage: Hashable, Sendable {
    case connected
    /// The reason, untranslated, as `errorReason` gives it.
    case failed(String)
}

/// The app's version, build and the commit it was built from, read from its Info.plist.
public struct AppVersionInfo: Hashable, Sendable {
    public var version: String
    public var build: String
    /// Nil for a build that was not stamped with one, such as a local debug build.
    public var commit: String?

    public init(version: String, build: String, commit: String?) {
        self.version = version
        self.build = build
        let trimmed = commit?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.commit = trimmed.isEmpty || trimmed.hasPrefix("$(") ? nil : trimmed
    }

    /// Reads `CFBundleShortVersionString`, `CFBundleVersion` and `KondisCommit`.
    public init(infoDictionary: [String: Any]) {
        self.init(
            version: infoDictionary["CFBundleShortVersionString"] as? String ?? "—",
            build: infoDictionary["CFBundleVersion"] as? String ?? "—",
            commit: infoDictionary["KondisCommit"] as? String
        )
    }

    /// "0.2.0 (14)".
    public var versionLabel: String { "\(version) (\(build))" }

    /// The commit's first twelve characters, enough to find it and short enough for one row.
    public var shortCommit: String? { commit.map { String($0.prefix(12)) } }
}
