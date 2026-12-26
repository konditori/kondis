import Foundation

/// A figure on an activity card before translation: [labelKey] is a translation key.
public struct CardStat: Hashable, Sendable {
    public var labelKey: String
    public var value: String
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
                value: weightIn(strength.volumeKg, strength.weightUnit ?? units.weightUnit)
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
    func text(_ dateStyle: DateFormatter.Style) -> String {
        FormatterCache.shared.string(from: date, .styles(date: dateStyle, time: .short), locale: locale, timeZone: timeZone)
    }
    switch days {
    case 0: return .today(time: text(.none))
    case 1: return .yesterday(time: text(.none))
    default: return .other(text(.medium))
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

/// Up to two initials of a name, for an avatar without a photo: "Ada Lovelace" is "AL", "ada" is "A", and no
/// name at all is "?".
public func initials(of name: String?) -> String {
    let words = (name ?? "").split(whereSeparator: \.isWhitespace)
    let letters = [words.first, words.count > 1 ? words.last : nil].compactMap { $0?.first }
    return letters.isEmpty ? "?" : letters.map { String($0).uppercased() }.joined()
}

/// How the feed writes a live workout.
public enum FeedFormat {
    /// Seconds a live workout has run: from its start to now, or to when it was paused, less earlier pauses.
    public static func liveElapsed(startedAt: String, pausedAt: String?, pausedSeconds: Int, now: Date = Date()) -> Int64 {
        guard let start = KondisDate.parse(startedAt) else { return 0 }
        let end = pausedAt.flatMap(KondisDate.parse) ?? now
        return wholeSeconds(from: start, to: end) - Int64(pausedSeconds)
    }

    /// The last set of a live workout, as "Bench press 80 kg × 5", or "Pull-up 8 reps" without a weight.
    public static func liveSet(exerciseName: String, weightKg: Double?, unit: String, reps: Int?, repsUnit: String) -> String {
        let load = weightKg.map { weightIn($0, unit) }
        let repsText = reps.map { load == nil ? "\($0) \(repsUnit)" : "× \($0)" }
        return [exerciseName, load, repsText].compactMap { $0 }.joined(separator: " ")
    }
}
