import Foundation

/// One activity on a matched route, ranked by how fast it went.
public struct RouteEffort: Hashable, Sendable {
    public var activity: Activity
    public var at: Date
    public var year: Int
    /// Average speed in metres per second, or nil when the activity has none.
    public var speed: Double?
    /// 1 for the fastest on the route, 2 for the next, and so on; 0 without a speed.
    public var overallRank: Int
    /// The same, counted within its year.
    public var yearRank: Int
}

/// One year of a matched route: its efforts newest first, and the fastest of them, if any has a speed.
public struct RouteEffortYear: Hashable, Sendable {
    public var year: Int
    public var efforts: [RouteEffort]
    public var best: RouteEffort?
}

/// The activities on a matched route, ranked as best efforts are, and which of them it was opened from, as the
/// Android client's MatchedRouteEfforts. Faster means a better pace for a run and a higher speed for a ride.
public struct MatchedRouteEfforts: Hashable, Sendable {
    public var cycling: Bool
    public var sourceActivityId: String?
    /// Every activity with a start time, oldest first.
    public var efforts: [RouteEffort]
    /// The calendar that the years are of.
    private let calendar: Calendar

    public init(history: MatchedRouteHistory?, calendar: Calendar = .current) {
        let activities = history?.activities ?? []
        let source = activities.first { $0.id == history?.sourceActivityId } ?? activities.first
        // Sorted stably, so activities that started at the same moment keep the server's order.
        let dated = activities.compactMap { activity in KondisDate.parse(activity.startedAt).map { (activity, $0) } }
            .enumerated()
            .sorted { $0.element.1 != $1.element.1 ? $0.element.1 < $1.element.1 : $0.offset < $1.offset }
            .map(\.element)
        self.init(
            dated: dated,
            cycling: source.map { ActivityDetailRules.isCycling($0.sport) } ?? false,
            sourceActivityId: source?.id,
            calendar: calendar
        )
    }

    /// The same activities by the years of [calendar], so that the device's time zone may change after they were loaded.
    public func by(_ calendar: Calendar = .current) -> MatchedRouteEfforts {
        guard calendar != self.calendar else { return self }
        return MatchedRouteEfforts(
            dated: efforts.map { ($0.activity, $0.at) },
            cycling: cycling,
            sourceActivityId: sourceActivityId,
            calendar: calendar
        )
    }

    /// Ranks activities that are sorted by their start.
    private init(dated: [(Activity, Date)], cycling: Bool, sourceActivityId: String?, calendar: Calendar) {
        self.cycling = cycling
        self.sourceActivityId = sourceActivityId
        self.calendar = calendar
        let speeds = dated.map { activity, _ in (activity.metrics?.avgSpeed).flatMap { $0 > 0 ? $0 : nil } }
        let years = dated.map { _, at in calendar.component(.year, from: at) }
        let overall = Self.ranks(Array(speeds.indices), speeds: speeds)
        var yearly: [Int: Int] = [:]
        for indices in Dictionary(grouping: speeds.indices, by: { years[$0] }).values {
            yearly.merge(Self.ranks(indices, speeds: speeds)) { first, _ in first }
        }
        efforts = dated.enumerated().map { index, entry in
            RouteEffort(
                activity: entry.0,
                at: entry.1,
                year: years[index],
                speed: speeds[index],
                overallRank: overall[index] ?? 0,
                yearRank: yearly[index] ?? 0
            )
        }
    }

    /// The efforts with a speed, oldest first: what the chart plots, so chart column `i` is `charted[i]`.
    public var charted: [RouteEffort] { efforts.filter { $0.speed != nil } }

    /// The fastest three, fastest first.
    public var podium: [RouteEffort] {
        efforts.filter { (1 ... 3).contains($0.overallRank) }.sorted { $0.overallRank < $1.overallRank }
    }

    /// The average of what the screen shows, as a speed in metres per second: the mean speed of a ride, and for a
    /// run the speed of its mean pace. Nil when no effort has a speed.
    public var averageSpeed: Double? {
        let speeds = efforts.compactMap(\.speed)
        guard !speeds.isEmpty else { return nil }
        let count = Double(speeds.count)
        return cycling
            ? speeds.reduce(0, +) / count
            : count / speeds.reduce(0) { $0 + 1 / $1 }
    }

    /// The efforts by year, newest year first, each newest first with that year's fastest.
    public var years: [RouteEffortYear] {
        Dictionary(grouping: efforts, by: \.year)
            .sorted { $0.key > $1.key }
            .map { year, efforts in
                RouteEffortYear(
                    year: year,
                    efforts: Array(efforts.reversed()),
                    best: efforts.filter { $0.yearRank > 0 }.min { $0.yearRank < $1.yearRank }
                )
            }
    }

    /// The chart column of the activity the screen was opened from, so the chart opens on it; nil when it has no
    /// speed to plot.
    public var sourceIndex: Int? {
        charted.firstIndex { $0.activity.id == sourceActivityId }
    }

    /// The charted efforts as chart points in `units`, with their all-time and year medals.
    public func points(units: UnitSystem) -> [ProgressPoint] {
        charted.map { effort in
            ProgressPoint(
                at: effort.at,
                value: Self.chartValue(speed: effort.speed ?? 0, cycling: cycling, units: units),
                rank: (1 ... 3).contains(effort.overallRank) ? effort.overallRank : nil,
                yearRank: (1 ... 3).contains(effort.yearRank) ? effort.yearRank : nil
            )
        }
    }

    /// A speed as the screen writes it: the pace of a run or the speed of a ride.
    public func performance(_ speed: Double?, units: UnitSystem, locale: Locale = .current) -> String {
        cycling ? formatSpeed(speed, units: units, locale: locale) : formatPace(speed, units: units)
    }

    /// How long an activity took moving, or in all when it has no moving time; nil without metrics.
    public static func movingTime(_ activity: Activity) -> String? {
        activity.metrics.map { formatDuration($0.movingTime ?? $0.elapsedTime) }
    }

    /// Places 1, 2, 3… among `indices` by speed, fastest first; the earlier of a tie ranks first.
    private static func ranks(_ indices: [Int], speeds: [Double?]) -> [Int: Int] {
        let ranked = indices.compactMap { index in speeds[index].map { (index, $0) } }
            .sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0 < $1.0 }
        return Dictionary(uniqueKeysWithValues: ranked.enumerated().map { place, entry in (entry.0, place + 1) })
    }

    /// A speed as the chart plots it, in the units it is read in: a ride's speed in km/h or mph, and a run's pace
    /// in seconds per kilometre or mile, so the value axis steps in round numbers of what is shown.
    public static func chartValue(speed: Double, cycling: Bool, units: UnitSystem) -> Double {
        switch (cycling, units) {
        case (true, .metric): speed * 3.6
        case (true, .imperial): speed * mphPerMetrePerSecond
        case (false, .metric): 1000 / speed
        case (false, .imperial): metresPerMile / speed
        }
    }

    /// The speed in metres per second that `chartValue` gave `value` for.
    public static func speed(chartValue value: Double, cycling: Bool, units: UnitSystem) -> Double {
        guard value > 0 else { return 0 }
        return switch (cycling, units) {
        case (true, .metric): value / 3.6
        case (true, .imperial): value / mphPerMetrePerSecond
        case (false, .metric): 1000 / value
        case (false, .imperial): metresPerMile / value
        }
    }

    /// A tick on the chart's value axis: a pace in whole minutes reads 5:00, a speed a bare number of km/h or
    /// mph, with one decimal only when the tick is not whole.
    public static func tickLabel(_ value: Double, cycling: Bool, locale: Locale = .current) -> String {
        guard cycling else { return formatDuration(value) }
        // A tick such as 0.1 × 250 that floating point cannot hold exactly still counts as whole.
        let whole = abs(value - value.rounded()) < 1e-6
        return String(format: whole ? "%.0f" : "%.1f", locale: locale, value)
    }

    private static let mphPerMetrePerSecond = 2.236936
    private static let metresPerMile = 1609.344
}
