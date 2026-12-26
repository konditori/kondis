import Foundation

// The medals on activity cards: which best efforts earn a badge, which one the card's banner celebrates, and
// how it reads. Ported from the Android client's AchievementComponents.kt.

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

/// The sentence of the record banner, as on the web: "Your 2nd fastest 5K!". [own] is whether the viewer set the
/// record.
public func achievementText(_ effort: BestEffortSummary, own: Bool, translations: Translations) -> String {
    let owner = translations.string(own ? "achievement_owner_you" : "achievement_owner_athlete")
    let rank = effort.overallRank == 1
        ? "" : strengthOrdinal(effort.overallRank, language: translations.locale) + " "
    let (key, name): (String, String?) = switch effort.type {
    case "longest_ride": ("achievement_longest_ride", nil)
    case "biggest_climb": ("achievement_biggest_climb", nil)
    case "elevation_gain": ("achievement_best", BestEffortText.label(effort.type, translations))
    case let type where BestEffortText.powerDuration(type) != nil:
        ("achievement_highest_power", BestEffortText.powerWindow(type, translations))
    default: ("achievement_fastest", BestEffortText.label(effort.type, translations))
    }
    return translations.string(key, [owner, rank] + [name].compactMap { $0 }) + "!"
}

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

/// The window of a power best effort in seconds; 0 for any other type.
func powerDuration(_ type: String) -> Int {
    guard let window = BestEffortText.powerDuration(type) else { return 0 }
    return switch window.unit {
    case .seconds: window.amount
    case .minutes: window.amount * 60
    case .hours: window.amount * 3600
    }
}
