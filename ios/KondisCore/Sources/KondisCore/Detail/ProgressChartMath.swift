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
    /// 1 for a whole label. The outgoing pinned year fades out over its last few points before the left edge.
    public var opacity: Double

    public init(year: Int, x: Double, opacity: Double = 1) {
        self.year = year
        self.x = x
        self.opacity = opacity
    }
}

/// Where a history row is on screen, top and bottom, in the list's visible coordinates.
public struct HistoryRowSpan: Hashable, Sendable {
    public var minY: Double
    public var maxY: Double

    public init(minY: Double, maxY: Double) {
        self.minY = minY
        self.maxY = maxY
    }
}

/// How the pinned progress chart and the history list under it follow each other, as on Android. Both scroll
/// through the same efforts, so each has a position measured in efforts, a fractional chart index, and the one
/// the person is not dragging is kept at the other's.
public enum HistorySync {
    /// The list's position, from `tops`, the top of each laid-out history row by chart index, and `floor`, the
    /// pinned chart's bottom edge. Between row A, the last whose top has passed under the chart, and row B below
    /// it, the position goes from A's index to B's as B's top climbs to the chart. Until a row reaches the chart
    /// it is the first row's index, and past the last row it stays there. Nil with no rows laid out.
    public static func position(tops: [Int: Double], floor: Double) -> Double? {
        let rows = tops.sorted { $0.value != $1.value ? $0.value < $1.value : $0.key > $1.key }
        guard let first = rows.first else { return nil }
        guard let above = rows.lastIndex(where: { $0.value <= floor }) else { return Double(first.key) }
        let a = rows[above]
        guard above + 1 < rows.count else { return Double(a.key) }
        let b = rows[above + 1]
        guard b.value > a.value else { return Double(a.key) }
        return Double(a.key) + Double(b.key - a.key) * (floor - a.value) / (b.value - a.value)
    }

    /// Where in the list, on the same scale as `tops`, the chart's `position` falls: the top of row k for
    /// position k, moving up toward row k + 1's top as the position grows toward k + 1. Scrolling the list so
    /// this sits at the chart's bottom edge gives it the chart's position. Nil when row k is not laid out.
    public static func listTarget(position: Double, tops: [Int: Double]) -> Double? {
        let k = Int(position.rounded(.down))
        guard let top = tops[k] else { return nil }
        let next = tops[k + 1] ?? top
        return top + (next - top) * (position - Double(k))
    }

    /// The lowest history row whose top is above `bottom`, the bottom of the screen: the oldest effort the list
    /// has reached. Nil while the history is still below.
    public static func lowestRow(_ rows: [String: HistoryRowSpan], above bottom: Double) -> String? {
        rows.filter { $0.value.minY < bottom }
            .max { $0.value.minY != $1.value.minY ? $0.value.minY < $1.value.minY : $0.key > $1.key }?
            .key
    }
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

    /// The columns to draw on a canvas that reaches one column past the view on either side: those on it, and one
    /// more so the trend runs off its edges.
    public static func drawnRange(offset: Double, viewport: Double, column: Double, count: Int) -> ClosedRange<Int> {
        let visible = visibleRange(offset: offset, viewport: viewport, column: column, count: count)
        return Swift.max(visible.lowerBound - 2, 0) ... Swift.min(visible.upperBound + 2, Swift.max(count - 1, 0))
    }

    /// The chart's position in efforts, scrolled `offset` into the plot: k when column k's right edge is at the
    /// right edge of the view, and fractions between. Nil before the chart is laid out.
    public static func position(offset: Double, viewport: Double, column: Double) -> Double? {
        guard column > 0, viewport > 0 else { return nil }
        return (offset + viewport) / column - 1
    }

    /// How far to scroll the plot of `count` columns for it to be at `position`, kept within its ends.
    public static func offset(position: Double, viewport: Double, column: Double, count: Int) -> Double {
        let end = Swift.max(0, Double(count) * column - viewport)
        return Swift.min(Swift.max((position + 1) * column - viewport, 0), end)
    }

    /// The newest of `count` columns in view at `position`, counting a column once its centre shows.
    public static func newestInView(position: Double, count: Int) -> Int {
        Swift.min(Swift.max(Int((position + 0.5).rounded(.down)), 0), Swift.max(count - 1, 0))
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

    /// The columns starting a year that get a label, decided once for the whole plot so scrolling never swaps
    /// one year's label for another's. Working back from the newest, a year whose label would run into the
    /// next labelled one is left out, so a short year gives way to the one after it.
    public static func labelledYears(years: [Int], column: Double, width: (Int) -> Double) -> Set<Int> {
        let gap = 4.0
        var labelled: Set<Int> = []
        var nextStart = Double.greatestFiniteMagnitude
        for index in years.indices.reversed() where startsYear(index, years: years) {
            let x = columnX(index, column: column) + gap
            guard x + width(years[index]) + 6 <= nextStart else { continue }
            labelled.insert(index)
            nextStart = x
        }
        return labelled
    }

    /// The year labels along the bottom of a plot scrolled `offset` into it, `viewport` wide. Only the years
    /// `labelledYears` picks get one. The year in view stays pinned at the left edge until the next year's mark
    /// pushes it out, fading over its last 4 points instead of being cut. A year starting near the right edge
    /// has its label pulled in to fit, a year mark beyond the right edge gets none, and a label pulled in so
    /// far that it would run into the one before it is left out. `width` measures a year's label.
    public static func yearLabels(
        years: [Int],
        offset: Double,
        viewport: Double,
        column: Double,
        width: (Int) -> Double
    ) -> [ProgressYearLabel] {
        guard !years.isEmpty, column > 0 else { return [] }
        let gap = 4.0
        let viewLeft = offset
        let viewRight = offset + viewport
        // The year pinned is that of the last mark at or before the left edge. Marks sit at column centres, so a
        // year whose mark is already in view gets its label beside the mark rather than pinned at the edge.
        let leftmost = Swift.min(Swift.max(Int((viewLeft / column - 0.5).rounded(.down)), 0), years.count - 1)
        let labelled = labelledYears(years: years, column: column, width: width)
        let pinnedYear = years[leftmost]
        let pinnedStart = years.firstIndex(of: pinnedYear) ?? 0
        let pinnedWidth = width(pinnedYear)
        let nextYear = years.indices.dropFirst(leftmost + 1).first { years[$0] != pinnedYear }
        let pinnedX = Swift.min(
            Swift.max(viewLeft, columnX(0, column: column)) + gap,
            nextYear.map { columnX($0, column: column) - pinnedWidth - 2 * gap } ?? .greatestFiniteMagnitude
        )
        let pinnedOpacity = Swift.min(Swift.max((pinnedX - viewLeft) / gap, 0), 1)
        var labels: [ProgressYearLabel] = []
        var labelEnd = -Double.greatestFiniteMagnitude
        if pinnedOpacity > 0, labelled.contains(pinnedStart) {
            labels.append(ProgressYearLabel(year: pinnedYear, x: pinnedX, opacity: pinnedOpacity))
            labelEnd = pinnedX + pinnedWidth
        }
        for index in years.indices.dropFirst(leftmost + 1) where labelled.contains(index) {
            let lineX = columnX(index, column: column)
            if lineX > viewRight { continue }
            let labelWidth = width(years[index])
            let x = Swift.min(lineX + gap, viewRight - labelWidth - gap)
            if x < labelEnd + 6 { continue }
            labels.append(ProgressYearLabel(year: years[index], x: x))
            labelEnd = x + labelWidth
        }
        return labels
    }

    /// A history's efforts as chart points, oldest first, with their all-time and year medals.
    public static func points(
        _ efforts: [BestEffortHistoryEffort],
        date: (BestEffortHistoryEffort) -> Date? = { KondisDate.parse($0.startedAt) }
    ) -> [ProgressPoint] {
        dated(efforts, date: date).map { effort, at in
            ProgressPoint(
                at: at,
                value: effort.value,
                rank: (1 ... 3).contains(effort.overallRank) ? effort.overallRank : nil,
                yearRank: (1 ... 3).contains(effort.yearRank) ? effort.yearRank : nil
            )
        }
    }

    /// The efforts the chart draws, in its order, oldest first: the chart's column `i` is effort `i`.
    public static func charted(
        _ efforts: [BestEffortHistoryEffort],
        date: (BestEffortHistoryEffort) -> Date? = { KondisDate.parse($0.startedAt) }
    ) -> [BestEffortHistoryEffort] {
        dated(efforts, date: date).map(\.effort)
    }

    private static func dated(
        _ efforts: [BestEffortHistoryEffort],
        date: (BestEffortHistoryEffort) -> Date?
    ) -> [(effort: BestEffortHistoryEffort, at: Date)] {
        efforts.compactMap { effort in date(effort).map { (effort, $0) } }
            .sorted { $0.at < $1.at }
    }
}

/// A trend through equally spaced values: each a Gaussian-weighted average of its neighbours, about two efforts
/// to either side, so one bad day bends the line without breaking it.
public func smoothTrend(_ values: [Double], spread: Double = ProgressChartMath.trendSpread) -> [Double] {
    // The weight of a neighbour by how far off it is, up to where it is too small for a Double to hold. At 0 a
    // neighbour changes neither sum, so leaving out the rest gives the very same trend.
    var weights: [Double] = []
    for offset in values.indices {
        let distance = Double(offset) / spread
        let weight = exp(-distance * distance / 2)
        if weight == 0 { break }
        weights.append(weight)
    }
    return values.indices.map { index in
        var total = 0.0
        var sum = 0.0
        for other in max(0, index - weights.count + 1) ..< min(values.count, index + weights.count) {
            let weight = weights[abs(other - index)]
            total += weight
            sum += weight * values[other]
        }
        return sum / total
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
