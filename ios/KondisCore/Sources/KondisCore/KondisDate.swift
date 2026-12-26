import Foundation

/// The API's timestamps are ISO 8601 strings ("2026-03-31T20:15:00.000Z"), kept as strings in the
/// models as the Android client does, and parsed where they are shown or compared.
public enum KondisDate {
    // ISO8601DateFormatter is not Sendable, and on Linux its first use from two threads at once can crash. The app
    // uses these from the main actor and from the recording actors, so they are only touched under the lock.
    private static let lock = NSLock()
    private nonisolated(unsafe) static let fractional = formatter([.withInternetDateTime, .withFractionalSeconds])
    private nonisolated(unsafe) static let whole = formatter([.withInternetDateTime])

    private static func formatter(_ options: ISO8601DateFormatter.Options) -> ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = options
        return formatter
    }

    public static func parse(_ value: String) -> Date? {
        lock.withLock { fractional.date(from: value) ?? whole.date(from: value) }
    }

    /// Formats [date] as the API expects: UTC with milliseconds, like JavaScript's toISOString().
    public static func string(from date: Date) -> String {
        lock.withLock { fractional.string(from: date) }
    }

    /// Formats [date] in UTC without a fraction.
    static func wholeSecondString(from date: Date) -> String {
        lock.withLock { whole.string(from: date) }
    }
}
