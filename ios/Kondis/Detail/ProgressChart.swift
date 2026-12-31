import KondisCore
import SwiftUI

/// Progress as one column per effort, oldest on the left, as the Android client's ProgressChart: every effort
/// gets the same room however far apart they fell, and a long history scrolls sideways under a fixed value
/// axis, opening on the latest. Better is always up, so a faster time sits higher. A smoothed trend runs
/// through the dots, the all-time best is gold, each year's best three are in their medal colours and each
/// year is marked along the bottom. Tap a column to read it. It opens on the latest, or with `opensOn` that
/// effort read and scrolled to the middle of the view. The arithmetic is KondisCore's ProgressChartMath. Fewer
/// than two points draw nothing.
struct ProgressChart: View {
    let points: [ProgressPoint]
    let formatValue: (Double) -> String
    let formatTick: (Double) -> String
    var higherIsBetter = true
    /// Values are times in seconds, so the axis steps by whole minutes.
    var durations = false
    /// Lets the screen follow the chart's sideways scroll and move it.
    var link: ProgressChartLink?
    /// The effort to open on, instead of the latest.
    var opensOn: Int?

    var body: some View {
        if points.count >= 2 {
            ProgressChartContent(
                layout: ProgressChartLayout(
                    points: points, higherIsBetter: higherIsBetter, durations: durations, formatTick: formatTick
                ),
                formatValue: formatValue,
                link: link,
                opensOn: opensOn.map { min(max($0, 0), points.count - 1) }
            )
            // Other points start over: the latest or `opensOn` selected, and scrolled to.
            .id(points)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(points.map { "\(formatDate($0.at, template: "yMMMd")): \(formatValue($0.value))" }.joined(separator: ", "))
        }
    }
}

/// The chart's side of keeping it and a list in step, as Android's ProgressChartState: where the chart is as it
/// scrolls, in efforts, and a way to scroll it to a given position. Position k has column k's right edge at the
/// chart's right edge, and fractions lie between, so the two can follow each other continuously.
@Observable
final class ProgressChartLink {
    struct Request: Equatable {
        let position: Double
        /// Tells one request from the next for the same position.
        let serial: Int
    }

    /// Where the chart is scrolled to; nil before it is laid out.
    fileprivate(set) var position: Double?
    fileprivate(set) var scrollRequest: Request?
    /// The oldest effort the list beside the chart has reached, as Strava marks it: this one and every newer one
    /// are drawn filled, older ones hollow. 0, the default, fills them all.
    var reachedFrom = 0
    /// Told when the person drags the chart sideways, so the screen knows the chart leads.
    @ObservationIgnored var onDrag: (() -> Void)?

    /// Scrolls the chart to `position`, as far as it goes.
    func scroll(to position: Double) {
        scrollRequest = Request(position: position, serial: (scrollRequest?.serial ?? 0) + 1)
    }
}

extension View {
    /// Calls `action` when the person drags this scroll view, but not when code scrolls it. From iOS 18 the
    /// scroll phase says so. On iOS 17 a drag gesture mostly along `axis` does; on later systems such a gesture
    /// would stop the scroll view under it from scrolling.
    func onUserScroll(_ axis: Axis, perform action: @escaping () -> Void) -> some View {
        modifier(UserScroll(axis: axis, action: action))
    }
}

private struct UserScroll: ViewModifier {
    let axis: Axis
    let action: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollPhaseChange { _, phase in
                if phase == .interacting { action() }
            }
        } else {
            content.simultaneousGesture(
                DragGesture(minimumDistance: 8).onChanged { drag in
                    let along = axis == .horizontal ? drag.translation.width : drag.translation.height
                    let across = axis == .horizontal ? drag.translation.height : drag.translation.width
                    if abs(along) > abs(across) { action() }
                }
            )
        }
    }
}

/// The whole plot, for scrolling it to an exact offset.
private struct ChartPlot: Hashable {}

/// What the chart draws that does not change as it scrolls, worked out once per set of points.
private struct ProgressChartLayout {
    let points: [ProgressPoint]
    let higherIsBetter: Bool
    let ticks: [Double]
    let tickLabels: [String]
    let trend: [Double]?
    let years: [Int]
    let best: Int?
    let yearTexts: [Int: Text]

    init(points: [ProgressPoint], higherIsBetter: Bool, durations: Bool, formatTick: (Double) -> String) {
        self.points = points
        self.higherIsBetter = higherIsBetter
        let values = points.map(\.value)
        ticks = niceTicks(
            values.min() ?? 0,
            values.max() ?? 0,
            steps: durations ? ProgressChartMath.durationSteps : nil
        )
        tickLabels = ticks.map(formatTick)
        trend = ProgressChartMath.trend(points)
        let calendar = Calendar.current
        years = points.map { calendar.component(.year, from: $0.at) }
        best = ProgressChartMath.bestIndex(points, higherIsBetter: higherIsBetter)
        var texts: [Int: Text] = [:]
        for year in Set(years) {
            texts[year] = Text(verbatim: String(year)).font(KondisFont.labelSmall).foregroundStyle(Palette.textMuted)
        }
        yearTexts = texts
    }
}

private struct ProgressChartContent: View {
    let layout: ProgressChartLayout
    let formatValue: (Double) -> String
    let link: ProgressChartLink?
    /// The effort read and centred when the chart opens; nil for the latest, at the end.
    let opensOn: Int?

    /// Nil for the one it opened on.
    @State private var selected: Int?
    /// How far the plot is scrolled from its start.
    @State private var offset: CGFloat = 0
    @State private var viewport: CGFloat = 0

    private static let space = "progress-chart"
    private let canvasHeight = CGFloat(ProgressChartMath.plotHeight + ProgressChartMath.yearRow)

    var body: some View {
        let points = layout.points
        let current = min(selected ?? opensOn ?? points.count - 1, points.count - 1)
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .lastTextBaseline, spacing: 10) {
                Text(verbatim: formatValue(points[current].value))
                    .font(KondisFont.headlineSmall)
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                Text(verbatim: formatDate(points[current].at, template: "yMMMd"))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
                    .lineLimit(1)
            }
            HStack(alignment: .top, spacing: 0) {
                axis.padding(.trailing, 8)
                VStack(alignment: .leading, spacing: 6) {
                    GeometryReader { geometry in
                        plot(viewport: geometry.size.width, selected: current)
                            .onChange(of: geometry.size.width, initial: true) { _, width in viewport = width }
                    }
                    .frame(height: canvasHeight)
                    Text(verbatim: visibleDates)
                        .font(KondisFont.labelSmall)
                        .foregroundStyle(Palette.textMuted)
                        .lineLimit(1)
                }
            }
            .padding(.top, 12)
        }
        .onChange(of: position, initial: true) { _, position in link?.position = position }
    }

    private var position: Double? {
        ProgressChartMath.position(
            offset: Double(offset),
            viewport: Double(viewport),
            column: ProgressChartMath.columnWidth(count: layout.points.count, viewport: Double(viewport))
        )
    }

    /// The value axis, which stays put while the efforts scroll past it. Each label is centred on its tick.
    private var axis: some View {
        ZStack(alignment: .topLeading) {
            Color.clear.frame(width: 0, height: canvasHeight)
            ForEach(Array(layout.ticks.enumerated()), id: \.offset) { index, tick in
                let y = CGFloat(ProgressChartMath.y(tick, ticks: layout.ticks, higherIsBetter: layout.higherIsBetter))
                Text(verbatim: layout.tickLabels[index])
                    .font(KondisFont.labelSmall)
                    .foregroundStyle(Palette.textMuted)
                    .lineLimit(1)
                    .fixedSize()
                    .alignmentGuide(VerticalAlignment.top) { dimensions in dimensions.height / 2 - y }
            }
        }
        .frame(height: canvasHeight, alignment: .topLeading)
    }

    /// The first and last dates in view, as the efforts scroll.
    private var visibleDates: String {
        let points = layout.points
        let column = ProgressChartMath.columnWidth(count: points.count, viewport: Double(viewport))
        let range = ProgressChartMath.visibleRange(
            offset: Double(offset), viewport: Double(viewport), column: column, count: points.count
        )
        let (first, last) = (points[range.lowerBound].at, points[range.upperBound].at)
        return "\(formatDate(first, template: "yMMMd")) – \(formatDate(last, template: "yMMMd"))"
    }

    private func plot(viewport: CGFloat, selected: Int) -> some View {
        let count = layout.points.count
        let column = ProgressChartMath.columnWidth(count: count, viewport: Double(viewport))
        return ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                // The canvas is only as wide as the view and moves along with it, so a long history costs no more to
                // draw than a short one.
                Color.clear
                    .frame(width: CGFloat(column) * CGFloat(count), height: canvasHeight)
                    .contentShape(Rectangle())
                    .gesture(
                        SpatialTapGesture().onEnded { tap in
                            self.selected = ProgressChartMath.columnIndex(
                                atX: Double(tap.location.x), column: column, count: count
                            )
                        }
                    )
                    .id(ChartPlot())
                    .background(
                        GeometryReader { content in
                            let scrolled = max(0, -content.frame(in: .named(Self.space)).minX)
                            canvas(column: column, selected: selected, viewport: viewport, offset: scrolled)
                                .frame(width: viewport + 2 * CGFloat(column), height: canvasHeight)
                                .offset(x: scrolled - CGFloat(column))
                                .onChange(of: scrolled, initial: true) { _, scrolled in offset = scrolled }
                        }
                    )
            }
            .coordinateSpace(.named(Self.space))
            .defaultScrollAnchor(opening(column: column, viewport: viewport))
            // Only a drag the person makes says the chart leads; scrolls made in code do not.
            .onUserScroll(.horizontal) { link?.onDrag?() }
            .onChange(of: link?.scrollRequest) { _, request in
                guard let request else { return }
                // To an exact offset, which iOS 17 can do: scrolling to the whole plot lines the same fraction
                // of it up with the same fraction of the view, so a fraction offset / (width − view) leaves the
                // plot scrolled by offset.
                let width = column * Double(count)
                let room = width - Double(viewport)
                guard room > 0 else { return }
                let target = ProgressChartMath.offset(
                    position: request.position, viewport: Double(viewport), column: column, count: count
                )
                proxy.scrollTo(ChartPlot(), anchor: UnitPoint(x: target / room, y: 0))
            }
        }
    }

    /// Where the plot opens: at its end, or with `opensOn` in the middle of the view as far as the plot goes. An
    /// anchor lines up the same fraction of the plot and the view, so a fraction offset / (width − view) leaves
    /// the plot scrolled by offset.
    private func opening(column: Double, viewport: CGFloat) -> UnitPoint {
        let count = layout.points.count
        let room = column * Double(count) - Double(viewport)
        guard let opensOn, room > 0 else { return .trailing }
        let centred = ProgressChartMath.columnX(opensOn, column: column) - Double(viewport) / 2
        return UnitPoint(x: min(max(centred, 0), room) / room, y: 0.5)
    }

    /// The part of the plot in view, scrolled `offset` into it, and a column more on either side.
    private func canvas(column: Double, selected: Int, viewport: CGFloat, offset: CGFloat) -> some View {
        let points = layout.points
        let ticks = layout.ticks
        let higherIsBetter = layout.higherIsBetter
        let trend = layout.trend
        let years = layout.years
        let best = layout.best
        let yearTexts = layout.yearTexts
        let scrolled = Double(offset)
        let visibleWidth = Double(viewport)
        let drawn = ProgressChartMath.drawnRange(
            offset: scrolled, viewport: visibleWidth, column: column, count: points.count
        )
        let plot = CGRect(x: 0, y: 0, width: CGFloat(column) * CGFloat(points.count), height: canvasHeight)
        let reachedFrom = link?.reachedFrom ?? 0
        let border = Palette.border
        let borderStrong = Palette.borderStrong
        let line = Palette.accentText
        let surface = Palette.surface
        let muted = Palette.textMuted
        let ring = Palette.text
        let gold = Palette.medalGold
        let silver = Palette.medalSilver
        let bronze = Palette.medalBronze
        return Canvas { context, size in
            // Everything below is placed in the whole plot, whose start is far to the left of the canvas.
            context.translateBy(x: CGFloat(column) - offset, y: 0)
            context.clip(to: Path(plot))
            let top = ProgressChartMath.plotInset
            let bottom = ProgressChartMath.plotHeight - ProgressChartMath.plotInset
            let yearRow = ProgressChartMath.yearRow
            let dot: CGFloat = 3.5
            func x(_ index: Int) -> Double { ProgressChartMath.columnX(index, column: column) }
            func y(_ value: Double) -> Double { ProgressChartMath.y(value, ticks: ticks, higherIsBetter: higherIsBetter) }
            func segment(_ from: CGPoint, _ to: CGPoint) -> Path {
                var path = Path()
                path.move(to: from)
                path.addLine(to: to)
                return path
            }
            func circle(_ center: CGPoint, _ radius: CGFloat) -> Path {
                Path(ellipseIn: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
            }
            func medal(_ rank: Int) -> Color { rank == 2 ? silver : rank == 3 ? bronze : gold }
            // Dot size and colour give the rank; a dot is filled once the list has reached its effort and hollow
            // until then.
            func drawDot(_ color: Color, _ radius: CGFloat, at center: CGPoint, filled: Bool) {
                let ring: CGFloat = 1.5
                context.fill(circle(center, radius + ring * 1.5), with: .color(surface))
                if filled {
                    context.fill(circle(center, radius), with: .color(color))
                } else {
                    context.stroke(circle(center, radius - ring / 2), with: .color(color), lineWidth: ring)
                }
            }

            for tick in ticks {
                context.stroke(
                    segment(CGPoint(x: 0, y: y(tick)), CGPoint(x: Double(plot.width), y: y(tick))),
                    with: .color(border),
                    lineWidth: 1
                )
            }
            // A faint line for each effort, and a stronger one with the year where a new year starts.
            for index in drawn {
                let newYear = ProgressChartMath.startsYear(index, years: years)
                context.stroke(
                    segment(
                        CGPoint(x: x(index), y: top),
                        CGPoint(x: x(index), y: newYear ? bottom + yearRow * 0.35 : bottom)
                    ),
                    with: .color(newYear ? border : border.opacity(0.45)),
                    lineWidth: 1
                )
            }
            // The year in view stays pinned to the left edge until the next year's mark pushes it out, fading
            // as it reaches the edge instead of being cut. A new year near the right edge has its label pulled
            // in to fit, and a label that would run into the one before it is left out.
            var resolved: [Int: GraphicsContext.ResolvedText] = [:]
            for (year, text) in yearTexts { resolved[year] = context.resolve(text) }
            let labels = ProgressChartMath.yearLabels(
                years: years, offset: scrolled, viewport: visibleWidth, column: column
            ) { year in
                Double(resolved[year]?.measure(in: size).width ?? 0)
            }
            for label in labels {
                guard let text = resolved[label.year] else { continue }
                var faded = context
                faded.opacity = label.opacity
                faded.draw(text, at: CGPoint(x: label.x, y: bottom + yearRow), anchor: .bottomLeading)
            }
            context.stroke(
                segment(CGPoint(x: x(selected), y: top), CGPoint(x: x(selected), y: bottom)),
                with: .color(borderStrong),
                lineWidth: 1.5
            )

            // The trend as a smooth curve through the midpoints, or with too few efforts a line joining them.
            func through(_ index: Int) -> CGPoint { CGPoint(x: x(index), y: y(trend?[index] ?? points[index].value)) }
            func midpoint(_ index: Int) -> CGPoint {
                let (a, b) = (through(index - 1), through(index))
                return CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
            }
            var path = Path()
            path.move(to: trend == nil || drawn.lowerBound == 0 ? through(drawn.lowerBound) : midpoint(drawn.lowerBound))
            for index in drawn.dropFirst() {
                if trend == nil {
                    path.addLine(to: through(index))
                } else {
                    path.addQuadCurve(to: midpoint(index), control: through(index - 1))
                    if index == points.count - 1 { path.addLine(to: through(index)) }
                }
            }
            context.stroke(path, with: .color(line), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))

            for index in drawn where index != best {
                let at = CGPoint(x: x(index), y: y(points[index].value))
                let filled = index >= reachedFrom
                switch ProgressChartMath.dot(index, points: points, best: best) {
                case let .podium(rank): drawDot(medal(rank), dot * 1.7, at: at, filled: filled)
                case let .yearMedal(rank): drawDot(medal(rank), dot * 1.1, at: at, filled: filled)
                case .plain, .best: drawDot(muted, dot, at: at, filled: filled)
                }
                if index == selected {
                    context.stroke(circle(at, dot * 2.4), with: .color(ring), lineWidth: 1.5)
                }
            }
            if let best, drawn.contains(best) {
                let at = CGPoint(x: x(best), y: y(points[best].value))
                drawDot(gold, dot * 2.1, at: at, filled: best >= reachedFrom)
                if best == selected {
                    context.stroke(circle(at, dot * 3), with: .color(ring), lineWidth: 1.5)
                }
            }
        }
    }
}
