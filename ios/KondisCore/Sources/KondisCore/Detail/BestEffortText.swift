import Foundation

/// Names, ranks and values of best efforts, for the detail screen's tables and the best-effort history.
/// The labels come from the shared catalog's `effort_<type>` keys; the English names here are the fallback
/// for a type the catalog does not know yet, as the Android client writes them.
public enum BestEffortText {
    private static let englishLabels: [String: String] = [
        "400m": "400 m",
        "1k": "1K",
        "half_mile": "1/2 mile",
        "1_mile": "1 mile",
        "2_miles": "2 miles",
        "5k": "5K",
        "10k": "10K",
        "15k": "15K",
        "10_miles": "10 miles",
        "20k": "20K",
        "half_marathon": "Half marathon",
        "30k": "30K",
        "marathon": "Marathon",
        "50k": "50K",
        "longest_ride": "Longest ride",
        "biggest_climb": "Biggest climb",
        "elevation_gain": "Elevation gain",
        "power_5s": "5 sec power",
        "power_15s": "15 sec power",
        "power_30s": "30 sec power",
        "power_1m": "1 min power",
        "power_2m": "2 min power",
        "power_3m": "3 min power",
        "power_5m": "5 min power",
        "power_8m": "8 min power",
        "power_10m": "10 min power",
        "power_15m": "15 min power",
        "power_20m": "20 min power",
        "power_30m": "30 min power",
        "power_45m": "45 min power",
        "power_1h": "1 hour power",
        "power_2h": "2 hour power",
    ]

    /// The catalog key of [type]'s label.
    public static func labelKey(_ type: String) -> String { "effort_\(type)" }

    /// The English label of [type], or the type itself when it is unknown.
    public static func englishLabel(_ type: String) -> String { englishLabels[type] ?? type }

    /// The name of [type] in the language of [translations], or the English one for a type they do not know yet.
    public static func label(_ type: String, _ translations: Translations) -> String {
        let key = labelKey(type)
        return translations.has(key) ? translations.string(key) : englishLabel(type)
    }

    /// A power effort's window alone, such as "5 min".
    public static func powerWindow(_ type: String, _ translations: Translations) -> String {
        guard let window = powerDuration(type) else { return label(type, translations) }
        return translations.string(powerDurationKey(window.unit), [String(window.amount)])
    }

    public static func isPower(_ type: String) -> Bool { type.hasPrefix("power_") }

    public enum PowerUnit: String, Sendable { case seconds = "s", minutes = "m", hours = "h" }

    /// The window of a power effort, such as (5, .minutes) for "power_5m"; nil for any other type.
    public static func powerDuration(_ type: String) -> (amount: Int, unit: PowerUnit)? {
        guard isPower(type) else { return nil }
        let rest = type.dropFirst("power_".count)
        guard let last = rest.last, let unit = PowerUnit(rawValue: String(last)),
              let amount = Int(rest.dropLast()), amount > 0
        else { return nil }
        return (amount, unit)
    }

    /// The catalog key for a power window's short label ("{amount} min").
    public static func powerDurationKey(_ unit: PowerUnit) -> String {
        switch unit {
        case .seconds: "power_duration_seconds"
        case .minutes: "power_duration_minutes"
        case .hours: "power_duration_hours"
        }
    }

    /// The medal an effort earned: its all-time podium place, else its place that year, else none.
    public static func achievementRank(overallRank: Int, yearRank: Int) -> Int? {
        if (1 ... 3).contains(overallRank) { return overallRank }
        if (1 ... 3).contains(yearRank) { return yearRank }
        return nil
    }

    public static func achievementRank(_ effort: BestEffort) -> Int? {
        achievementRank(overallRank: effort.overallRank, yearRank: effort.yearRank)
    }

    /// The catalog key and arguments of the line under a medalled effort, such as "New 2nd best of 2026".
    public static func achievementText(_ effort: BestEffort) -> (key: String, arguments: [String])? {
        rankText(overallRank: effort.overallRank, yearRank: effort.yearRank, year: effort.year)
    }

    /// The place of an effort in the top three: of all time, or else within its [year].
    public static func rankText(overallRank: Int, yearRank: Int, year: Int) -> (key: String, arguments: [String])? {
        switch (overallRank, yearRank) {
        case (1, _): ("new_best_all_time", [])
        case (2, _): ("new_second_best_all_time", [])
        case (3, _): ("new_third_best_all_time", [])
        case (_, 1): ("new_best_year", [String(year)])
        case (_, 2): ("new_second_best_year", [String(year)])
        case (_, 3): ("new_third_best_year", [String(year)])
        default: nil
        }
    }

    /// The pace of a run or the speed of a ride over an effort.
    public static func rate(distance: Double, elapsedTime: Double, cycling: Bool, units: UnitSystem) -> String {
        let speed = elapsedTime > 0 ? distance / elapsedTime : nil
        return cycling ? formatSpeed(speed, units: units) : formatPace(speed, units: units)
    }

    public static func heartRate(_ bpm: Int?) -> String { bpm.map { "\($0) bpm" } ?? "—" }

    public static func watts(_ value: Double) -> String { "\(Int(value)) W" }

    /// An effort's figure in its own kind: a distance, a climb, a power, or a time.
    public static func value(
        _ value: Double,
        valueKind: String,
        units: UnitSystem,
        locale: Locale = .current
    ) -> String {
        switch valueKind {
        case "distance": formatDistance(value, units: units, locale: locale)
        case "elevation": formatElevation(value, units: units)
        case "power": watts(value)
        default: formatDuration(value)
        }
    }

    /// What goes with an effort's figure: the pace of a timed run or the speed of a timed ride, and how long a
    /// distance or a climb took. Nil for a power, or when there is nothing to work it out from.
    public static func secondary(
        _ effort: BestEffortHistoryEffort,
        history: BestEffortHistory,
        units: UnitSystem,
        locale: Locale = .current
    ) -> String? {
        switch history.valueKind {
        case "duration":
            guard let distance = history.distance, effort.value > 0 else { return nil }
            return history.sport == "ride"
                ? formatSpeed(distance / effort.value, units: units, locale: locale)
                : formatPace(distance / effort.value, units: units)
        case "distance", "elevation":
            return effort.elapsedTime > 0 ? formatDuration(effort.elapsedTime) : nil
        default:
            return nil
        }
    }

    /// A history's efforts by year, newest year first, each newest first with that year's best beside it.
    public static func years(
        _ efforts: [BestEffortHistoryEffort],
        date: (BestEffortHistoryEffort) -> Date? = { KondisDate.parse($0.startedAt) }
    ) -> [BestEffortYear] {
        Dictionary(grouping: efforts, by: \.year)
            .sorted { $0.key > $1.key }
            .compactMap { entry -> BestEffortYear? in
                guard let best = entry.value.min(by: { $0.yearRank < $1.yearRank }) else { return nil }
                let newestFirst = entry.value
                    .map { (effort: $0, at: date($0) ?? .distantPast) }
                    .sorted { $0.at > $1.at }
                return BestEffortYear(year: entry.key, efforts: newestFirst.map(\.effort), best: best)
            }
    }

    /// The catalog key and arguments naming an all-time place, given the effort's [label] and the place written
    /// as an [ordinal]: "5K PR" for the best, "2nd fastest 10K" for a time, "Longest ride, 2nd best" for
    /// anything else.
    public static func rankTitle(
        rank: Int,
        valueKind: String,
        label: String,
        ordinal: String
    ) -> (key: String, arguments: [String]) {
        if rank == 1 { return ("best_effort_pr", [label]) }
        if valueKind == "duration" { return ("ranked_fastest_effort", [ordinal, label]) }
        return ("best_effort_ranked", [label, ordinal])
    }

    /// The all-time podium of a history, best first.
    public static func podium(_ efforts: [BestEffortHistoryEffort]) -> [BestEffortHistoryEffort] {
        efforts.filter { (1 ... 3).contains($0.overallRank) }.sorted { $0.overallRank < $1.overallRank }
    }
}

/// One year of a best-effort history: its efforts newest first, and the best of them.
public struct BestEffortYear: Hashable, Sendable {
    public var year: Int
    public var efforts: [BestEffortHistoryEffort]
    public var best: BestEffortHistoryEffort
}
