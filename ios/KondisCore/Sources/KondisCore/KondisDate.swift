import Foundation

/// The API's timestamps are ISO 8601 strings ("2026-03-31T20:15:00.000Z"), kept as strings in the
/// models as the Android client does, and parsed where they are shown or compared.
public enum KondisDate {
    // ISO8601DateFormatter is thread-safe; it is only configured here.
    private nonisolated(unsafe) static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private nonisolated(unsafe) static let whole: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    public static func parse(_ value: String) -> Date? {
        fractional.date(from: value) ?? whole.date(from: value)
    }

    /// Formats [date] as the API expects: UTC with milliseconds, like JavaScript's toISOString().
    public static func string(from date: Date) -> String {
        fractional.string(from: date)
    }
}
