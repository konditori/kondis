import Foundation

/// The figures of the matched-routes screen: every activity on the route as a pace (seconds per kilometre)
/// for runs or a speed (meters per second) for rides, their average, extremes and trend.
public struct MatchedRouteStats: Hashable, Sendable {
    public struct Point: Hashable, Sendable, Identifiable {
        public var id: Int { index }
        public var index: Int
        public var activityId: String
        /// Seconds per kilometre for a run, meters per second for a ride.
        public var value: Double
        /// The average of this effort and its neighbours, the line that shows the trend.
        public var trend: Double
    }

    public var cycling: Bool
    public var sourceActivityId: String?
    /// Activities with a speed, oldest first.
    public var points: [Point]
    public var average: Double
    public var fastest: Double
    public var slowest: Double
    public var activityCount: Int

    public init(history: MatchedRouteHistory) {
        let activities = history.activities ?? []
        let source = activities.first { $0.id == history.sourceActivityId } ?? activities.first
        let cycling = source.map { ActivityDetailRules.isCycling($0.sport) } ?? false
        self.cycling = cycling
        sourceActivityId = source?.id
        activityCount = activities.count
        let chronological = activities.sorted { $0.startedAt < $1.startedAt }
        let measured: [(String, Double)] = chronological.compactMap { activity in
            Self.chartValue(speed: activity.metrics?.avgSpeed, cycling: cycling).map { (activity.id, $0) }
        }
        let values = measured.map(\.1)
        points = measured.enumerated().map { index, entry in
            let window = values[max(0, index - 1) ... min(values.count - 1, index + 1)]
            return Point(
                index: index,
                activityId: entry.0,
                value: entry.1,
                trend: window.reduce(0, +) / Double(window.count)
            )
        }
        average = values.isEmpty ? 0 : values.reduce(0, +) / Double(values.count)
        // Faster is a higher speed for a ride and a lower pace for a run.
        fastest = (cycling ? values.max() : values.min()) ?? 0
        slowest = (cycling ? values.min() : values.max()) ?? 0
    }

    /// Newest first, for the list under the chart.
    public static func listed(_ history: MatchedRouteHistory) -> [Activity] {
        (history.activities ?? []).sorted { $0.startedAt > $1.startedAt }
    }

    /// A speed as the chart plots it, or nil without one.
    public static func chartValue(speed: Double?, cycling: Bool) -> Double? {
        guard let speed, speed > 0 else { return nil }
        return cycling ? speed : 1000 / speed
    }

    /// A chart value written as a pace or a speed.
    public func performance(_ chartValue: Double, units: UnitSystem, locale: Locale = .current) -> String {
        cycling
            ? formatSpeed(chartValue, units: units, locale: locale)
            : formatPace(chartValue > 0 ? 1000 / chartValue : nil, units: units)
    }

    /// How far an activity's speed is from the route's average, or nil when either is missing.
    public func difference(speed: Double?) -> Double? {
        guard average != 0, let value = Self.chartValue(speed: speed, cycling: cycling) else { return nil }
        return value - average
    }

    /// Whether a difference from the average is the good kind: faster than usual.
    public func isFaster(_ difference: Double) -> Bool { cycling ? difference > 0 : difference < 0 }

    /// A difference from the average: "+1.2 km/h" for a ride, "-12 s/km" for a run, in the viewer's units.
    public func differenceLabel(_ difference: Double, units: UnitSystem, locale: Locale = .current) -> String {
        if cycling {
            let factor = units == .metric ? 3.6 : 2.236936
            return String(format: "%+.1f", locale: locale, difference * factor) + (units == .metric ? " km/h" : " mph")
        }
        let seconds = units == .metric ? difference : difference * ActivitySplits.mile / ActivitySplits.kilometre
        let rounded = Int(seconds.rounded(.towardZero))
        return (rounded >= 0 ? "+" : "") + "\(rounded) s/\(units == .metric ? "km" : "mi")"
    }
}
