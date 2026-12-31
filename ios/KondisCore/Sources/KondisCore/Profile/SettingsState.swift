import Foundation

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
