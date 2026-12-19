import Foundation

public enum UnitSystem: String, CaseIterable, Codable, Sendable {
    case metric = "Metric"
    case imperial = "Imperial"

    /// The name the account stores, "metric" or "imperial".
    public var account: String { rawValue.lowercased() }

    /// The unit a weight is typed in by default: pounds for imperial, else kilos.
    public var weightUnit: String { self == .imperial ? "lb" : "kg" }

    public static func fromAccount(_ value: String?) -> UnitSystem? {
        allCases.first { $0.account == value }
    }
}

public func displayName(of activity: Activity) -> String {
    if let name = activity.name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return name }
    return sportLabel(activity.sport)
}

extension Activity {
    public var displayName: String { KondisCore.displayName(of: self) }
}

public func sportLabel(_ sport: String, locale: Locale = .current) -> String {
    sport
        .replacingOccurrences(of: "_", with: " ")
        .split(separator: " ", omittingEmptySubsequences: false)
        .map { word in
            guard let first = word.first else { return "" }
            return String(first).uppercased(with: locale) + word.dropFirst()
        }
        .joined(separator: " ")
        .replacingOccurrences(of: "E Bike", with: "E-bike")
        .replacingOccurrences(of: "Hiit", with: "HIIT")
}

public func defaultWorkoutTitle(sport: String, startedAt: Date, timeZone: TimeZone = .current) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let hour = calendar.component(.hour, from: startedAt)
    let timeOfDay = switch hour {
    case 5 ... 11: "Morning"
    case 12 ... 16: "Afternoon"
    case 17 ... 21: "Evening"
    default: "Night"
    }
    let activity = switch sport.lowercased() {
    case "run", "trail_run": "Run"
    case "walk", "hike": "Walk"
    case "ride", "virtual_ride", "ebike": "Ride"
    case "swim": "Swim"
    default: "Workout"
    }
    return "\(timeOfDay) \(activity)"
}

private func formatNumber(_ format: String, _ value: Double, locale: Locale) -> String {
    String(format: format, locale: locale, value)
}

public func formatDistance(_ meters: Double?, units: UnitSystem, locale: Locale = .current) -> String {
    guard let meters else { return "—" }
    let distance = units == .metric ? meters / 1000 : meters / 1609.344
    let value = formatNumber(distance >= 10 ? "%.1f" : "%.2f", distance, locale: locale)
    return "\(value) \(units == .metric ? "km" : "mi")"
}

public func formatElevation(_ meters: Double?, units: UnitSystem) -> String {
    guard let meters else { return "—" }
    return units == .metric ? "\(Int(meters.rounded())) m" : "\(Int((meters * 3.28084).rounded())) ft"
}

public func formatDuration(_ seconds: Double?) -> String {
    guard let seconds else { return "—" }
    let total = max(0, Int(seconds.rounded()))
    let hours = total / 3600
    let minutes = (total % 3600) / 60
    let secs = total % 60
    return hours > 0
        ? String(format: "%d:%02d:%02d", hours, minutes, secs)
        : String(format: "%d:%02d", minutes, secs)
}

public func formatPace(_ metersPerSecond: Double?, units: UnitSystem, swim: Bool = false) -> String {
    guard let metersPerSecond, metersPerSecond > 0 else { return "—" }
    let distance: Double = switch (swim, units) {
    case (true, .metric): 100
    case (true, .imperial): 91.44
    case (false, .metric): 1000
    case (false, .imperial): 1609.344
    }
    let seconds = Int((distance / metersPerSecond).rounded())
    let unit = switch (swim, units) {
    case (true, .metric): "100m"
    case (true, .imperial): "100yd"
    case (false, .metric): "km"
    case (false, .imperial): "mi"
    }
    return String(format: "%d:%02d", seconds / 60, seconds % 60) + " /\(unit)"
}

public func formatSpeed(_ metersPerSecond: Double?, units: UnitSystem, locale: Locale = .current) -> String {
    guard let metersPerSecond else { return "—" }
    return units == .metric
        ? formatNumber("%.1f km/h", metersPerSecond * 3.6, locale: locale)
        : formatNumber("%.1f mph", metersPerSecond * 2.236936, locale: locale)
}

/// A medium date with a short time in the device's zone, or the string itself when it does not parse.
public func formatDateTime(_ instant: String, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
    guard let date = KondisDate.parse(instant) else { return instant }
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.dateStyle = .medium
    formatter.timeStyle = .short
    return formatter.string(from: date)
}

/// A medium date in the device's zone, "Mar 31, 2026", or the string itself when it does not parse.
public func formatDate(_ instant: String, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
    guard let date = KondisDate.parse(instant) else { return instant }
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.dateStyle = .medium
    formatter.timeStyle = .none
    return formatter.string(from: date)
}

/// A date in the device's zone written from a template such as "dMMM" or "MMMyyyy", in the order and words
/// of [locale], or the string itself when it does not parse.
public func formatDate(
    _ instant: String,
    template: String,
    locale: Locale = .current,
    timeZone: TimeZone = .current
) -> String {
    guard let date = KondisDate.parse(instant) else { return instant }
    return formatDate(date, template: template, locale: locale, timeZone: timeZone)
}

public func formatDate(
    _ date: Date,
    template: String,
    locale: Locale = .current,
    timeZone: TimeZone = .current
) -> String {
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.setLocalizedDateFormatFromTemplate(template)
    return formatter.string(from: date)
}

/// The weekday and a medium date, "Sun Mar 1, 2026", or the string itself when it does not parse.
public func formatWeekdayDate(_ instant: String, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
    guard KondisDate.parse(instant) != nil else { return instant }
    let weekday = formatDate(instant, template: "EEE", locale: locale, timeZone: timeZone)
    return "\(weekday) \(formatDate(instant, locale: locale, timeZone: timeZone))"
}
