import Foundation

// The arithmetic of the progress chart on best efforts, as the Android client's ProgressChart.kt does it: one
// column per effort at equal spacing, a fixed value axis of round ticks, better always up, a smoothed trend,
// medal dots and the years marked along the bottom.

/// One effort or session on a progress chart.
public struct ProgressPoint: Hashable, Sendable {
    public var at: Date
    public var value: Double
    /// 1 to 3 for an all-time podium effort, drawn as a large medal dot.
    public var rank: Int?
    /// 1 to 3 for one of its year's best three, drawn in that medal's colour.
    public var yearRank: Int?

    public init(at: Date, value: Double, rank: Int? = nil, yearRank: Int? = nil) {
        self.at = at
        self.value = value
        self.rank = rank
        self.yearRank = yearRank
    }
}

/// How a point is drawn: the all-time best large and gold, the rest of the all-time podium medium in silver or
/// bronze, a year's best three small in their medal colours, anything else a hollow muted dot.
public enum ProgressDot: Hashable, Sendable {
    case best
    case podium(rank: Int)
    case yearMedal(rank: Int)
    case plain
}

/// Where a year's label goes along the bottom of the chart, in the scrolling plot's own coordinates.
public struct ProgressYearLabel: Hashable, Sendable {
    public var year: Int
    public var x: Double
}

public enum ProgressChartMath {
    /// The plot's height, without the row of years under it.
    public static let plotHeight = 176.0
    public static let yearRow = 20.0
    /// The space above the top tick and below the bottom one.
    public static let plotInset = 8.0
    /// A column narrower than this is too narrow to tap.
    public static let minColumn = 30.0
    /// From this many efforts on, a smoothed trend replaces the line joining them.
    public static let trendFrom = 5
    public static let trendSpread = 1.6

    /// Tick steps for times in seconds: whole seconds, minutes and hours and the halves and quarters between.
    public static let durationSteps: [Double] = [
        1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 18000, 36000,
    ]

    /// Each effort's column: wide enough to tap, and spread over the whole width when they all fit.
    public static func columnWidth(count: Int, viewport: Double) -> Double {
        guard count > 0 else { return minColumn }
        return Swift.max(minColumn, viewport / Double(count))
    }

    /// The middle of a column.
    public static func columnX(_ index: Int, column: Double) -> Double {
        column * (Double(index) + 0.5)
    }

    /// The column under a tap at `x` in the plot.
    public static func columnIndex(atX x: Double, column: Double, count: Int) -> Int {
        guard count > 0, column > 0 else { return 0 }
        return Swift.min(Swift.max(Int((x / column).rounded(.down)), 0), count - 1)
    }

    /// The first and last columns at least partly in view, scrolled `offset` into the plot.
    public static func visibleRange(offset: Double, viewport: Double, column: Double, count: Int) -> ClosedRange<Int> {
        guard count > 0, column > 0 else { return 0 ... 0 }
        let first = Swift.min(Swift.max(Int((offset / column).rounded(.down)), 0), count - 1)
        let end = Int(((offset + viewport) / column).rounded(.up)) - 1
        return first ... Swift.min(Swift.max(end, first), count - 1)
    }

    /// Where `value` sits vertically, shared by the fixed axis and the scrolling plot so their lines meet. Better
    /// is always up, so with `higherIsBetter` false the lowest value is drawn at the top.
    public static func y(_ value: Double, ticks: [Double], higherIsBetter: Bool) -> Double {
        let top = plotInset
        let bottom = plotHeight - plotInset
        guard let low = ticks.first, let high = ticks.last, high > low else { return (top + bottom) / 2 }
        let ratio = (value - low) / (high - low)
        return bottom - (bottom - top) * (higherIsBetter ? ratio : 1 - ratio)
    }

    /// The index of the best point: the highest value, or the lowest when lower is better.
    public static func bestIndex(_ points: [ProgressPoint], higherIsBetter: Bool) -> Int? {
        guard !points.isEmpty else { return nil }
        return higherIsBetter
            ? points.indices.max { points[$0].value < points[$1].value }
            : points.indices.min { points[$0].value < points[$1].value }
    }

    public static func dot(_ index: Int, points: [ProgressPoint], best: Int?) -> ProgressDot {
        if index == best { return .best }
        let point = points[index]
        if let rank = point.rank, (1 ... 3).contains(rank) { return .podium(rank: rank) }
        if let rank = point.yearRank, (1 ... 3).contains(rank) { return .yearMedal(rank: rank) }
        return .plain
    }

    /// The trend through the points, or nil when there are too few for one and the line joins them instead.
    public static func trend(_ points: [ProgressPoint]) -> [Double]? {
        points.count >= trendFrom ? smoothTrend(points.map(\.value)) : nil
    }

    /// Whether a column starts a new year, so it gets a stronger line reaching into the row of years.
    public static func startsYear(_ index: Int, years: [Int]) -> Bool {
        index == 0 || years[index] != years[index - 1]
    }

    /// The year labels along the bottom of a plot scrolled `offset` into it. The year in view stays pinned at
    /// the left edge until the next year's mark pushes it out, and a year whose label would run into the one
    /// before it goes unlabelled. `width` measures a year's label.
    public static func yearLabels(
        years: [Int],
        offset: Double,
        column: Double,
        width: (Int) -> Double
    ) -> [ProgressYearLabel] {
        guard !years.isEmpty, column > 0 else { return [] }
        let leftmost = Swift.min(Swift.max(Int((offset / column).rounded(.down)), 0), years.count - 1)
        let pinnedYear = years[leftmost]
        let pinnedWidth = width(pinnedYear)
        let nextYear = years.indices.dropFirst(leftmost + 1).first { years[$0] != pinnedYear }
        let pinnedX = Swift.min(
            Swift.max(offset, columnX(0, column: column)) + 4,
            nextYear.map { columnX($0, column: column) - pinnedWidth - 8 } ?? .greatestFiniteMagnitude
        )
        var labels = [ProgressYearLabel(year: pinnedYear, x: pinnedX)]
        var labelEnd = pinnedX + pinnedWidth
        for index in years.indices.dropFirst(leftmost + 1) where years[index] != years[index - 1] {
            let x = columnX(index, column: column) + 4
            if x < labelEnd + 6 { continue }
            labels.append(ProgressYearLabel(year: years[index], x: x))
            labelEnd = x + width(years[index])
        }
        return labels
    }

    /// A history's efforts as chart points, oldest first, with their all-time and year medals.
    public static func points(_ efforts: [BestEffortHistoryEffort]) -> [ProgressPoint] {
        efforts.compactMap { effort -> ProgressPoint? in
            guard let at = KondisDate.parse(effort.startedAt) else { return nil }
            return ProgressPoint(
                at: at,
                value: effort.value,
                rank: (1 ... 3).contains(effort.overallRank) ? effort.overallRank : nil,
                yearRank: (1 ... 3).contains(effort.yearRank) ? effort.yearRank : nil
            )
        }
        .sorted { $0.at < $1.at }
    }
}

/// A trend through equally spaced values: each a Gaussian-weighted average of its neighbours, about two efforts
/// to either side, so one bad day bends the line without breaking it.
public func smoothTrend(_ values: [Double], spread: Double = ProgressChartMath.trendSpread) -> [Double] {
    values.indices.map { index in
        var weights = 0.0
        var sum = 0.0
        for (other, value) in values.enumerated() {
            let distance = Double(other - index) / spread
            let weight = exp(-distance * distance / 2)
            weights += weight
            sum += weight * value
        }
        return sum / weights
    }
}

/// Three or four round values spanning `min` to `max`, so the grid lines land on numbers a person would pick.
/// Times in seconds step by whole minutes and their halves and quarters, given as `steps`, so a 5K axis reads
/// 25:00, 30:00.
public func niceTicks(_ min: Double, _ max: Double, steps: [Double]? = nil) -> [Double] {
    let spread = max - min
    let range = spread > 0 ? spread : Swift.max(abs(max) * 0.1, 1.0)
    let rough = range / 3
    let magnitude = pow(10, floor(log10(rough)))
    let step = steps?.first { $0 >= rough }
        ?? (([1.0, 2.0, 2.5, 5.0, 10.0].first { $0 * magnitude >= rough } ?? 10.0) * magnitude)
    let low = floor(min / step) * step
    let high = ceil(max / step) * step
    // Rounded rather than cut, so a step such as 0.1 that floating point cannot hold exactly keeps its last tick.
    let count = Swift.max(Int(((high - low) / step).rounded()), 1)
    return (0 ... count).map { low + Double($0) * step }
}
