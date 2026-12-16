import Foundation

/// One split of an activity: a kilometre or a mile, the last one usually shorter.
public struct SplitSegment: Hashable, Sendable {
    /// The split's place, 1 for the first kilometre or mile.
    public var number: Int
    public var distance: Double
    public var elapsedTime: Double
    public var avgHr: Int?
    public var elevationChange: Double?

    public init(number: Int, distance: Double, elapsedTime: Double, avgHr: Int? = nil, elevationChange: Double? = nil) {
        self.number = number
        self.distance = distance
        self.elapsedTime = elapsedTime
        self.avgHr = avgHr
        self.elevationChange = elevationChange
    }
}

/// A row of the splits table, formatted.
public struct SplitRow: Hashable, Sendable, Identifiable {
    public var id: Int
    public var label: String
    public var rate: String
    public var heartRate: String
    public var elevation: String
}

/// The splits table: the server's kilometre splits, or mile splits worked out from the elevation profile for
/// imperial units, the way the server cuts kilometres.
public enum ActivitySplits {
    public static let kilometre = 1000.0
    public static let mile = 1609.344

    /// Whether the splits are kilometres or miles, for the table's first column heading.
    public enum Unit: Sendable, Equatable { case kilometre, mile }

    /// The splits to show for [units]. Miles need a profile to cut from; without one the server's kilometres
    /// stay, with paces still in the chosen units.
    public static func segments(_ analysis: ActivityAnalysis?, units: UnitSystem) -> (unit: Unit, segments: [SplitSegment]) {
        guard let analysis else { return (.kilometre, []) }
        if units == .imperial {
            let miles = segments(fromProfile: analysis.profile, length: mile)
            if !miles.isEmpty { return (.mile, miles) }
        }
        let kilometres = analysis.splits.enumerated().map { index, split in
            SplitSegment(
                number: index + 1,
                distance: split.distance,
                elapsedTime: split.elapsedTime,
                avgHr: split.avgHr,
                elevationChange: split.elevationChange
            )
        }
        return (.kilometre, kilometres)
    }

    /// Cuts [profile] into splits of [length] meters by interpolating the time at each boundary, as the server
    /// does with the full streams.
    public static func segments(fromProfile profile: [ProfilePoint], length: Double) -> [SplitSegment] {
        guard length > 0, profile.count > 1, let finalDistance = profile.last?.distance, finalDistance > 0 else {
            return []
        }
        var result: [SplitSegment] = []
        var start = 0.0
        var number = 1
        while start < finalDistance {
            let end = min(start + length, finalDistance)
            if let startTime = time(at: start, in: profile), let endTime = time(at: end, in: profile), endTime > startTime {
                let startAltitude = altitude(at: startTime, in: profile)
                let endAltitude = altitude(at: endTime, in: profile)
                result.append(SplitSegment(
                    number: number,
                    distance: end - start,
                    elapsedTime: endTime - startTime,
                    avgHr: averageHeartRate(from: startTime, to: endTime, in: profile),
                    elevationChange: startAltitude.flatMap { from in endAltitude.map { $0 - from } }
                ))
            }
            start += length
            number += 1
        }
        return result
    }

    /// The formatted rows. The last split shows its own length ("0.42") when it is clearly short of a whole one.
    public static func rows(
        _ segments: [SplitSegment],
        unit: Unit,
        units: UnitSystem,
        cycling: Bool,
        locale: Locale = .current
    ) -> [SplitRow] {
        let length = unit == .mile ? mile : kilometre
        return segments.enumerated().map { index, segment in
            let isLastPartial = index == segments.count - 1 && segment.distance < length - 5
            return SplitRow(
                id: segment.number,
                label: isLastPartial
                    ? String(format: "%.2f", locale: locale, segment.distance / length)
                    : String(segment.number),
                rate: BestEffortText.rate(
                    distance: segment.distance, elapsedTime: segment.elapsedTime, cycling: cycling, units: units
                ),
                heartRate: segment.avgHr.map(String.init) ?? "—",
                elevation: formatElevation(segment.elevationChange, units: units)
            )
        }
    }

    // MARK: Interpolation, as server/src/utils/activity-details.ts

    static func time(at distance: Double, in profile: [ProfilePoint]) -> Double? {
        guard profile.count > 1 else { return nil }
        for index in 1 ..< profile.count {
            let before = profile[index - 1], after = profile[index]
            guard after.distance >= before.distance, distance >= before.distance, distance <= after.distance
            else { continue }
            if after.distance == before.distance { return after.time }
            let ratio = (distance - before.distance) / (after.distance - before.distance)
            return before.time + ratio * (after.time - before.time)
        }
        return nil
    }

    static func altitude(at time: Double, in profile: [ProfilePoint]) -> Double? {
        guard profile.count > 1 else { return nil }
        for index in 1 ..< profile.count {
            let before = profile[index - 1], after = profile[index]
            guard time >= before.time, time <= after.time else { continue }
            if after.time == before.time { return after.altitude }
            let ratio = (time - before.time) / (after.time - before.time)
            return before.altitude + ratio * (after.altitude - before.altitude)
        }
        return nil
    }

    static func averageHeartRate(from start: Double, to end: Double, in profile: [ProfilePoint]) -> Int? {
        let included = profile.filter { $0.time >= start && $0.time <= end }.compactMap(\.heartRate)
        guard !included.isEmpty else { return nil }
        return Int((Double(included.reduce(0, +)) / Double(included.count)).rounded())
    }
}

/// A point of the elevation chart, in the viewer's units.
public struct ElevationPoint: Hashable, Sendable, Identifiable {
    public var id: Int
    /// Kilometres or miles from the start.
    public var distance: Double
    /// Meters or feet.
    public var altitude: Double
    public var heartRate: Int?
}

/// The elevation chart's data: the profile in the viewer's units, thinned to what a phone can draw.
public struct ElevationChartData: Hashable, Sendable {
    public var points: [ElevationPoint]
    public var minAltitude: Double
    public var maxAltitude: Double
    public var totalDistance: Double
    /// "km" or "mi".
    public var distanceUnit: String
    /// "m" or "ft".
    public var altitudeUnit: String

    /// The altitude axis: the profile's range with a margin, never flatter than ten units so a level route
    /// does not draw its noise as hills.
    public var altitudeDomain: ClosedRange<Double> {
        let spread = maxAltitude - minAltitude
        let margin = max(spread * 0.1, (10 - spread) / 2, 1)
        return (minAltitude - margin) ... (maxAltitude + margin)
    }

    public static let maxPoints = 300

    /// Nil when there is too little profile to draw.
    public init?(profile: [ProfilePoint], units: UnitSystem, maxPoints: Int = ElevationChartData.maxPoints) {
        guard profile.count > 1 else { return nil }
        let distanceScale = units == .metric ? 1 / ActivitySplits.kilometre : 1 / ActivitySplits.mile
        let altitudeScale = units == .metric ? 1 : 3.28084
        let sampled = Self.downsample(profile, limit: max(2, maxPoints))
        points = sampled.enumerated().map { index, point in
            ElevationPoint(
                id: index,
                distance: point.distance * distanceScale,
                altitude: point.altitude * altitudeScale,
                heartRate: point.heartRate
            )
        }
        let altitudes = points.map(\.altitude)
        minAltitude = altitudes.min() ?? 0
        maxAltitude = altitudes.max() ?? 0
        totalDistance = points.last?.distance ?? 0
        distanceUnit = units == .metric ? "km" : "mi"
        altitudeUnit = units == .metric ? "m" : "ft"
    }

    /// Evenly spaced samples that keep the first and last point, as the server downsamples.
    static func downsample<T>(_ points: [T], limit: Int) -> [T] {
        guard points.count > limit, limit > 1 else { return points }
        let step = Double(points.count - 1) / Double(limit - 1)
        return (0 ..< limit).map { points[Int((Double($0) * step).rounded())] }
    }
}
