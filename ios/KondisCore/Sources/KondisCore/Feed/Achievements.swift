import Foundation

// The medals on activity cards: which best efforts earn a badge, which one the card's banner celebrates, and
// how it reads. Ported from the Android client's AchievementComponents.kt; the wording is English there too.

/// The rank a badge shows: an all-time top three wins over the rank within the year.
public func achievementRank(_ effort: BestEffortSummary) -> Int {
    (1 ... 3).contains(effort.overallRank) ? effort.overallRank : effort.yearRank
}

/// At most three badges, one per rank, best first.
public func distinctAchievementEfforts(_ efforts: [BestEffortSummary]) -> [BestEffortSummary] {
    var seen = Set<Int>()
    var result: [BestEffortSummary] = []
    // A stable sort, as Kotlin's sortedBy, so equal ranks keep the server's order.
    let sorted = efforts.enumerated().sorted { lhs, rhs in
        let (left, right) = (achievementRank(lhs.element), achievementRank(rhs.element))
        return left == right ? lhs.offset < rhs.offset : left < right
    }
    for (_, effort) in sorted where seen.insert(achievementRank(effort)).inserted {
        result.append(effort)
        if result.count == 3 { break }
    }
    return result
}

/// Whether the number after the badges adds anything: not when the badges already show every achievement.
public func shouldShowAchievementCount(_ count: Int, _ efforts: [BestEffortSummary]) -> Bool {
    if count <= 1 { return false }
    let ranks = Set(distinctAchievementEfforts(efforts).map(achievementRank))
    if count == 2, ranks.isSuperset(of: [2, 3]) { return false }
    if count == 3, ranks.isSuperset(of: [1, 2, 3]) { return false }
    return true
}

extension Activity {
    /// The all-time top-three effort the card's banner celebrates: power records first, then the longest
    /// duration, then the longest distance, then the better rank.
    public func personalRecord() -> BestEffortSummary? {
        guard let efforts = topBestEfforts else { return nil }
        let records = efforts.filter { (1 ... 3).contains($0.overallRank) }
        guard !records.isEmpty else { return nil }
        let power = records.filter { $0.type.hasPrefix("power_") }
        let candidates = power.isEmpty ? records : power
        // Like Kotlin's maxWithOrNull, the first of equal maxima wins.
        var best: BestEffortSummary?
        for effort in candidates {
            guard let current = best else {
                best = effort
                continue
            }
            if isRanked(current, below: effort) { best = effort }
        }
        return best
    }
}

private func isRanked(_ lhs: BestEffortSummary, below rhs: BestEffortSummary) -> Bool {
    let left = (powerDuration(lhs.type), bestEffortDistance(lhs.type), lhs.overallRank)
    let right = (powerDuration(rhs.type), bestEffortDistance(rhs.type), rhs.overallRank)
    if left.0 != right.0 { return left.0 < right.0 }
    if left.1 != right.1 { return left.1 < right.1 }
    // Between efforts of equal weight, the better (lower) rank is celebrated.
    return left.2 > right.2
}

/// The banner's sentence for [effort], such as "Your 2nd fastest 5K!".
public func achievementText(_ effort: BestEffortSummary) -> String {
    let ordinal = switch effort.overallRank {
    case 2: "2nd "
    case 3: "3rd "
    default: ""
    }
    switch effort.type {
    case "longest_ride": return "Your \(ordinal)longest ride!"
    case "biggest_climb": return "Your \(ordinal)biggest climb!"
    default:
        if effort.type.hasPrefix("power_") {
            return "Your \(ordinal)highest power output for \(powerDurationLabel(effort.type)) ever!"
        }
        let verb = effort.type == "elevation_gain" ? "best" : "fastest"
        return "Your \(ordinal)\(verb) \(bestEffortLabel(effort.type))!"
    }
}

private let bestEffortLabels: [String: String] = [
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
    "5_miles": "5 miles",
    "40k": "40K",
    "80k": "80K",
    "50_miles": "50 miles",
    "90k": "90K",
    "100k": "100K",
    "100_miles": "100 miles",
    "180k": "180K",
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

public func bestEffortLabel(_ type: String) -> String { bestEffortLabels[type] ?? type }

private let bestEffortDistances: [String: Double] = [
    "400m": 400,
    "1k": 1000,
    "half_mile": 804.672,
    "1_mile": 1609.344,
    "2_miles": 3218.688,
    "5k": 5000,
    "5_miles": 8046.72,
    "10k": 10000,
    "15k": 15000,
    "10_miles": 16093.44,
    "20k": 20000,
    "half_marathon": 21097.5,
    "30k": 30000,
    "40k": 40000,
    "marathon": 42195,
    "50k": 50000,
    "80k": 80000,
    "50_miles": 80467.2,
    "90k": 90000,
    "100k": 100_000,
    "100_miles": 160_934.4,
    "180k": 180_000,
    "longest_ride": .infinity,
]

func bestEffortDistance(_ type: String) -> Double { bestEffortDistances[type] ?? 0 }

/// "power_5m" as its amount and unit letter.
private func powerParts(_ type: String) -> (amount: String, unit: Character)? {
    guard type.hasPrefix("power_") else { return nil }
    let rest = type.dropFirst("power_".count)
    guard let unit = rest.last, "smh".contains(unit) else { return nil }
    let amount = rest.dropLast()
    guard !amount.isEmpty, amount.allSatisfy(\.isASCII), amount.allSatisfy(\.isNumber) else { return nil }
    return (String(amount), unit)
}

/// The window of a power best effort in seconds; 0 for any other type.
func powerDuration(_ type: String) -> Int {
    guard let parts = powerParts(type), let amount = Int(parts.amount) else { return 0 }
    return amount * (parts.unit == "h" ? 3600 : parts.unit == "m" ? 60 : 1)
}

func powerDurationLabel(_ type: String) -> String {
    guard let parts = powerParts(type) else {
        let label = bestEffortLabel(type)
        return label.hasSuffix(" power") ? String(label.dropLast(" power".count)) : label
    }
    let unit = parts.unit == "h" ? "hour" : parts.unit == "m" ? "minute" : "second"
    return "\(parts.amount) \(unit)\(parts.amount == "1" ? "" : "s")"
}

public func rankDescription(_ rank: Int) -> String {
    rank == 1 ? "personal record for the year" : "number \(rank) for the year"
}
