import Foundation

/// The rules of the value a set's keypad edits, as the Android keypad applies them: at most eight
/// characters, one decimal point, and a point only for weights and distances. The system number pad types a
/// comma in locales that write one, so a comma counts as the point.
public enum StrengthEntry {
    public static let maxLength = 8

    /// [text] cleaned to what the keypad accepts, or nil when the edit should be refused.
    public static func sanitize(_ text: String, allowsDecimal: Bool) -> String? {
        let normalized = text.replacingOccurrences(of: ",", with: ".")
        guard normalized.allSatisfy({ $0.isASCII && ($0.isNumber || $0 == ".") }), normalized.count <= maxLength else { return nil }
        let points = normalized.filter { $0 == "." }.count
        if points > (allowsDecimal ? 1 : 0) { return nil }
        // A leading point reads as "0.", as the keypad starts a fresh decimal.
        return normalized.hasPrefix(".") ? "0" + normalized : normalized
    }

    /// The number [text] holds, with either a point or a comma.
    public static func number(_ text: String) -> Double? {
        guard let value = Double(text.replacingOccurrences(of: ",", with: ".")), value.isFinite else { return nil }
        return value
    }
}

/// The rest timer's clock, from the workout's rest start and end.
public enum StrengthRestClock {
    /// Whole seconds of rest left, counted up so the last second shows "00:01" rather than "00:00", or 0 when
    /// no rest runs.
    public static func remaining(restEndsAt: String?, now: Date) -> Int {
        guard let end = restEndsAt.flatMap(KondisDate.parse) else { return 0 }
        return max(Int(floor(end.timeIntervalSince(now))) + 1, 0)
    }

    /// The rest's full length in seconds, or 0 when none is set.
    public static func duration(restStartedAt: String?, restEndsAt: String?) -> Int {
        guard let start = restStartedAt.flatMap(KondisDate.parse), let end = restEndsAt.flatMap(KondisDate.parse)
        else { return 0 }
        return Int(floor(end.timeIntervalSince(start)))
    }

    /// How far through the rest it is, 0 to 1.
    public static func progress(remaining: Int, duration: Int) -> Double {
        guard duration > 0 else { return 0 }
        return min(max(1 - Double(remaining) / Double(duration), 0), 1)
    }
}
