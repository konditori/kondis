import Foundation

/// One Codable value kept in a JSON file: the app's offline cache and queues (where the Android client
/// uses Room). Writes are atomic, so a crash mid-write leaves the previous value.
public actor JSONFileStore<Value: Codable & Sendable> {
    public nonisolated let url: URL

    public init(url: URL) {
        self.url = url
    }

    /// A store in the app's Application Support directory (created if needed), excluded from backups as
    /// the Android client's cache and queues are.
    public init(name: String) {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory())
        self.init(url: base.appendingPathComponent("Kondis", isDirectory: true).appendingPathComponent("\(name).json"))
    }

    public func load() -> Value? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? KondisJSON.decoder().decode(Value.self, from: data)
    }

    public func save(_ value: Value) throws {
        try writeProtected(KondisJSON.encoder().encode(value), to: url, options: .atomic)
    }

    /// Loads, changes and saves the value in one step, so concurrent updates cannot overwrite each other.
    @discardableResult
    public func update(default initial: @autoclosure () -> Value, _ change: (inout Value) -> Void) throws -> Value {
        var value = load() ?? initial()
        change(&value)
        try save(value)
        return value
    }

    public func clear() {
        try? FileManager.default.removeItem(at: url)
    }
}

/// Writes [data] to [url], in a directory made if needed. The file can be read once the device has been unlocked
/// after a restart, and stays out of backups.
func writeProtected(_ data: Data, to url: URL, options: Data.WritingOptions = []) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    #if os(iOS)
        try data.write(to: url, options: options.union(.completeFileProtectionUntilFirstUserAuthentication))
    #else
        try data.write(to: url, options: options)
    #endif
    var fileURL = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? fileURL.setResourceValues(values)
}
