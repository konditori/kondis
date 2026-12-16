import Foundation

// The profile page's figures, as the Android client's ui/profile/ProfileFormat.kt and ProfileScreen.kt write them.

/// Looks up a translated string: the key and its placeholder values in order. The app passes its `tr`, tests a fake.
public typealias ProfileTranslate = (_ key: String, _ arguments: [String]) -> String

/// A long stretch of time in hours and minutes, such as "9 h 40 min" or "35 min".
public func formatHoursMinutes(_ seconds: Int64) -> String {
    let minutes = (max(seconds, 0) + 30) / 60
    let hours = minutes / 60
    return hours > 0 ? "\(hours) h \(minutes % 60) min" : "\(minutes) min"
}

/// A strength volume in whole kilos or pounds, such as "8 438 kg", with the locale's grouping.
public func formatVolume(_ kg: Double, unit: String, locale: Locale = .current) -> String {
    let value = (unit == "lb" ? kg / KG_PER_LB : kg).rounded()
    let formatter = NumberFormatter()
    formatter.locale = locale
    formatter.numberStyle = .decimal
    formatter.usesGroupingSeparator = true
    formatter.maximumFractionDigits = 0
    let text = formatter.string(from: NSNumber(value: value)) ?? String(Int64(value))
    return "\(text) \(unit)"
}

/// "December 2026", with the month capitalised in languages that write it in lower case.
public func formatMonth(_ month: YearMonth, locale: Locale = .current) -> String {
    let utc = TimeZone(identifier: "UTC") ?? .current
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = utc
    formatter.dateFormat = "LLLL yyyy"
    let text = formatter.string(from: month.firstDay(in: utc))
    guard let first = text.first else { return text }
    return String(first).uppercased(with: locale) + text.dropFirst()
}

/// The short weekday of a wall-clock start, such as "Tue", for the log's day column.
public func formatWeekdayShort(_ start: LocalDateTime, locale: Locale = .current) -> String {
    let utc = TimeZone(identifier: "UTC") ?? .current
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = utc
    guard let date = calendar.date(from: DateComponents(year: start.year, month: start.month, day: start.day))
    else { return "" }
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = utc
    formatter.dateFormat = "EEE"
    return formatter.string(from: date)
}

/// The log row's three figures: distance, moving time and pace or speed; or lifts, sets and volume.
public func logColumns(
    _ activity: Activity,
    units: UnitSystem,
    locale: Locale = .current,
    translate: ProfileTranslate
) -> [String] {
    if let strength = activity.strength {
        let lifts = strength.exerciseCount ?? strength.exercises.count
        return [
            lifts == 1 ? translate("profile_lifts_one", []) : translate("profile_lifts", [String(lifts)]),
            strength.workingSets == 1
                ? translate("profile_sets_one", [])
                : translate("profile_sets", [String(strength.workingSets)]),
            strength.volumeKg > 0
                ? formatVolume(strength.volumeKg, unit: strength.weightUnit ?? units.weightUnit, locale: locale)
                : "",
        ]
    }
    let metrics = activity.metrics
    let sport = activity.sport
    let pace = sport.contains("run") || sport == "walk" || sport == "hike"
    let distance = metrics?.distance.flatMap { $0 > 0 ? $0 : nil }
    let third: String = if distance == nil {
        ""
    } else if pace {
        formatPace(metrics?.avgSpeed, units: units)
    } else {
        formatSpeed(metrics?.avgSpeed, units: units, locale: locale)
    }
    return [
        distance.map { formatDistance($0, units: units, locale: locale) } ?? "",
        formatDuration(metrics?.movingTime ?? metrics?.elapsedTime),
        third,
    ]
}

/// The line under a month's name: "5 activities · 61.0 km · 3 h 45 min · Volume 8,400 kg".
public func monthTotalsLine(
    _ totals: MonthTotals,
    units: UnitSystem,
    locale: Locale = .current,
    translate: ProfileTranslate
) -> String {
    var parts = [
        totals.count == 1
            ? translate("profile_activities_one", [])
            : translate("profile_activities", [String(totals.count)]),
    ]
    if totals.distance > 0 { parts.append(formatDistance(totals.distance, units: units, locale: locale)) }
    if totals.movingTime > 0 { parts.append(formatHoursMinutes(totals.movingTime)) }
    if totals.volumeKg > 0 {
        parts.append("\(translate("strength_volume", [])) \(formatVolume(totals.volumeKg, unit: units.weightUnit, locale: locale))")
    }
    return parts.joined(separator: " · ")
}

extension Activity {
    /// The records the log row counts. As on the feed card: the first time a lift is done sets records, but they
    /// are no news, so a workout counts the records it beat.
    public var logRecordCount: Int { strength?.records.count ?? achievementCount ?? 0 }

    /// The heaviest top set of a workout, which the log row shows under its figures.
    public var heaviestTopSet: StrengthTopSet? { strength?.topSets.max { $0.weightKg < $1.weightKg } }
}
