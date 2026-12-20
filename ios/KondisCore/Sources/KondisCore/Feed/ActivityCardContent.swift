import Foundation

/// A figure on an activity card before translation: [labelKey] is a translation key.
public struct CardStat: Hashable, Sendable {
    public var labelKey: String
    public var value: String

    public init(labelKey: String, value: String) {
        self.labelKey = labelKey
        self.value = value
    }
}

/// Runs, walks and hikes read as pace; everything else as speed.
public func isPaceSport(_ sport: String) -> Bool {
    sport.contains("run") || sport == "walk" || sport == "hike"
}

/// The three figures under an activity card's title: a strength workout's time, sets and volume (in the unit it
/// was logged in, else the viewer's), or distance, pace or speed, and moving time.
public func activityCardStats(_ activity: Activity, units: UnitSystem, locale: Locale = .current) -> [CardStat] {
    if let strength = activity.strength {
        return [
            CardStat(labelKey: "strength_duration", value: formatDuration(Double(strength.durationSeconds))),
            CardStat(labelKey: "strength_sets", value: String(strength.sets)),
            CardStat(
                labelKey: "strength_volume",
                value: FeedFormat.weight(kg: strength.volumeKg, unit: strength.weightUnit ?? units.weightUnit)
            ),
        ]
    }
    let metrics = activity.metrics
    return [
        CardStat(labelKey: "distance", value: formatDistance(metrics?.distance, units: units, locale: locale)),
        isPaceSport(activity.sport)
            ? CardStat(labelKey: "pace", value: formatPace(metrics?.avgSpeed, units: units))
            : CardStat(labelKey: "speed", value: formatSpeed(metrics?.avgSpeed, units: units, locale: locale)),
        CardStat(labelKey: "time", value: formatDuration(metrics?.movingTime ?? metrics?.elapsedTime)),
    ]
}

/// When an activity happened, as the card says it: today or yesterday with the time, else the date and time.
public enum FeedDate: Hashable, Sendable {
    case today(time: String)
    case yesterday(time: String)
    case other(String)
}

public func feedDate(
    _ instant: String,
    now: Date = Date(),
    locale: Locale = .current,
    timeZone: TimeZone = .current
) -> FeedDate {
    guard let date = KondisDate.parse(instant) else { return .other(instant) }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let days = calendar.dateComponents(
        [.day],
        from: calendar.startOfDay(for: date),
        to: calendar.startOfDay(for: now)
    ).day
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.dateStyle = .none
    formatter.timeStyle = .short
    switch days {
    case 0: return .today(time: formatter.string(from: date))
    case 1: return .yesterday(time: formatter.string(from: date))
    default: return .other(formatDateTime(instant, locale: locale, timeZone: timeZone))
    }
}

/// A tag as its chip shows it: "long_run" reads "Long run".
public func tagLabel(_ tag: String) -> String {
    let spaced = tag.replacingOccurrences(of: "_", with: " ")
    guard let first = spaced.first else { return spaced }
    return String(first).uppercased() + spaced.dropFirst()
}

/// What an activity card's swipeable visual shows, in order: the route map, then the photos.
public enum CardVisual: Hashable, Sendable, Identifiable {
    case map
    case image(ActivityImage)

    public var id: String {
        switch self {
        case .map: "map"
        case let .image(image): "image-\(image.id)"
        }
    }
}

public func cardVisuals(_ activity: Activity) -> [CardVisual] {
    let hasMap = (activity.track?.coordinates.count ?? 0) > 1
    return (hasMap ? [.map] : []) + activity.images.map(CardVisual.image)
}

/// The path of the best rendition of a photo for a card or slide: the preview, else the original, else the
/// thumbnail. A video shows its poster frame.
public func slidePath(_ image: ActivityImage) -> String? {
    ActivityDetailRules.displayPath(image)
}

/// Up to two initials of a name, for an avatar without a photo: "Ada Lovelace" is "AL", "ada" is "A", and no
/// name at all is "?".
public func initials(of name: String?) -> String {
    let words = (name ?? "").split(whereSeparator: \.isWhitespace)
    let letters = [words.first, words.count > 1 ? words.last : nil].compactMap { $0?.first }
    return letters.isEmpty ? "?" : letters.map { String($0).uppercased() }.joined()
}

/// Small formatting helpers the feed shares with nothing else. They follow the strength screens' rules (two
/// decimals at most, a clock that grows hours only when needed) without depending on them.
public enum FeedFormat {
    public static let kgPerLb = 0.45359237

    /// A weight in kilos written in [unit], "kg" or "lb": "102.5 kg", "226 lb".
    public static func weight(kg: Double, unit: String) -> String {
        unit == "lb" ? "\(number(kg / kgPerLb)) lb" : "\(number(kg)) kg"
    }

    /// At most two decimals, without trailing zeros, always with a point.
    public static func number(_ value: Double) -> String {
        var text = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), value)
        while text.hasSuffix("0") { text.removeLast() }
        if text.hasSuffix(".") { text.removeLast() }
        return text == "-0" ? "0" : text
    }

    /// A workout clock: "04:05" under an hour, "1:02:03" from an hour.
    public static func clock(_ seconds: Int) -> String {
        let safe = max(0, seconds)
        let minutes = safe / 60
        return minutes >= 60
            ? String(format: "%d:%02d:%02d", minutes / 60, minutes % 60, safe % 60)
            : String(format: "%02d:%02d", minutes, safe % 60)
    }

    /// Seconds a live workout has run: from its start to now, or to when it was paused, less earlier pauses.
    public static func liveElapsed(startedAt: String, pausedAt: String?, pausedSeconds: Int, now: Date = Date()) -> Int {
        guard let start = KondisDate.parse(startedAt) else { return 0 }
        let end = pausedAt.flatMap(KondisDate.parse) ?? now
        return Int(end.timeIntervalSince(start).rounded(.down)) - pausedSeconds
    }

    /// The last set of a live workout, as "Bench press 80 kg × 5", or "Pull-up 8 reps" without a weight.
    public static func liveSet(exerciseName: String, weightKg: Double?, unit: String, reps: Int?, repsUnit: String) -> String {
        let load = weightKg.map { weight(kg: $0, unit: unit) }
        let repsText = reps.map { load == nil ? "\($0) \(repsUnit)" : "× \($0)" }
        return [exerciseName, load, repsText].compactMap { $0 }.joined(separator: " ")
    }
}
