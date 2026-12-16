import KondisCore
import SwiftUI

// The workout as it looked in the gym, matching the web's WorkoutLifts, LoggedSets, SetGlyph and LiftBadge.

/// One set drawn the way it looked in the gym. A barbell set is the loaded end of the bar on the whole sleeve,
/// plates heaviest first and drawn to the IWF bar drawing, a dumbbell set is a dumbbell, and anything else is
/// a column as tall as its share of the lift's heaviest set. A set with no weight draws nothing.
struct SetGlyph: View {
    let weightKg: Double?
    let equipment: String?
    let barKg: Double?
    let heaviestKg: Double
    let height: CGFloat
    var unit: String = "kg"

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        if let drawing = SetGlyphGeometry.drawing(
            weightKg: weightKg, equipment: equipment, barKg: barKg, heaviestKg: heaviestKg, unit: unit
        ) {
            let dark = colorScheme == .dark
            Canvas { context, size in
                let scale = size.height / SetGlyphGeometry.viewHeight
                func rect(_ x: Double, _ y: Double, _ width: Double, _ height: Double, radius: Double) -> Path {
                    Path(
                        roundedRect: CGRect(x: x * scale, y: y * scale, width: width * scale, height: height * scale),
                        cornerRadius: radius * scale
                    )
                }
                let mid = SetGlyphGeometry.mid
                let iron = strengthColor(dark ? SetGlyphGeometry.ironOnDark : SetGlyphGeometry.iron)
                switch drawing {
                case let .plates(viewWidth, plates):
                    let spec = SetGlyphGeometry.spec
                    context.fill(
                        rect(0, mid - spec.sleeveDiameter / 2, viewWidth, spec.sleeveDiameter, radius: 8),
                        with: .color(strengthColor(SetGlyphGeometry.steel))
                    )
                    context.fill(
                        rect(0, mid - spec.collarDiameter / 2, spec.collarWidth, spec.collarDiameter, radius: 8),
                        with: .color(strengthColor(SetGlyphGeometry.steelDark))
                    )
                    for plate in plates {
                        let colours = SetGlyphGeometry.plateColours(plate.weightKg)
                        // The black change plate would vanish into a dark card without a lighter rim.
                        let rim = dark && SetGlyphGeometry.isBlackPlate(plate.weightKg)
                            ? SetGlyphGeometry.ironOnDark : colours.edge
                        let shape = rect(plate.x, mid - plate.height / 2, plate.width, plate.height, radius: 10)
                        context.fill(shape, with: .color(strengthColor(colours.fill)))
                        context.stroke(shape, with: .color(strengthColor(rim)), lineWidth: 10 * scale)
                    }
                case .dumbbell:
                    context.fill(rect(120, mid - 28, 280, 56, radius: 14), with: .color(strengthColor(SetGlyphGeometry.steel)))
                    context.fill(rect(40, mid - 120, 100, 240, radius: 30), with: .color(iron))
                    context.fill(rect(380, mid - 120, 100, 240, radius: 30), with: .color(iron))
                case let .column(share):
                    let top = SetGlyphGeometry.viewHeight - 450 * share - 10
                    context.fill(rect(15, top, 120, 450 * share, radius: 24), with: .color(iron))
                }
            }
            .frame(width: height * drawing.viewWidth / SetGlyphGeometry.viewHeight, height: height)
            .accessibilityHidden(true)
        }
    }
}

/// "2nd" or "2:a", as the web writes a rank, in the app's language.
func strengthOrdinal(_ value: Int) -> String {
    strengthOrdinal(value, language: AppTranslations.shared.locale)
}

/// A trophy for a lift that set an all-time record in the workout, else a medal for a top-three heaviest set
/// of the year, coloured like the running and riding medals. With [labelled] the words show too.
struct LiftBadge: View {
    let record: Bool
    let yearRank: Int?
    let year: Int?
    var labelled: Bool = false
    var size: CGFloat = 16

    private var content: (rank: Int, label: String)? {
        if record { return (1, tr("strength_record")) }
        guard let rank = yearRank, let year else { return nil }
        let label = rank == 1
            ? tr("strength_year_medal", year)
            : tr("strength_year_medal_ranked", strengthOrdinal(rank), year)
        return (rank, label)
    }

    var body: some View {
        if let content {
            let tint = achievementColor(content.rank)
            HStack(spacing: 6) {
                if record {
                    Image(systemName: "trophy.fill")
                        .resizable()
                        .scaledToFit()
                        .foregroundStyle(tint)
                        .frame(width: size, height: size)
                } else {
                    MedalIcon(tint: tint)
                        .frame(width: size, height: size)
                }
                if labelled {
                    Text(verbatim: content.label)
                        .font(KondisFont.labelLarge)
                        .foregroundStyle(Palette.text)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(content.label)
        }
    }
}

/// A figure with its unit in the muted colour, as the stat strip writes it.
private struct WeightFigure: View {
    let value: String
    let size: CGFloat

    var body: some View {
        let parts = value.split(separator: " ", maxSplits: 1).map(String.init)
        let number = parts.first ?? value
        let unit = parts.count > 1 ? parts[1] : nil
        var figure = AttributedString(number)
        figure.font = KondisFont.custom(size, .semibold)
        figure.foregroundColor = Palette.text
        if let unit {
            var suffix = AttributedString(" \(unit)")
            suffix.font = KondisFont.custom(14, .medium)
            suffix.foregroundColor = Palette.textMuted
            figure += suffix
        }
        return Text(figure)
            .lineLimit(1)
            .fixedSize()
    }
}

/// Each lift in a finished workout, laid out in the same three columns as the stats above it, with one drawing
/// for each run of sets at one weight. Past [limit] lifts a line says how many more there are.
struct WorkoutLifts: View {
    let summary: StrengthSummary
    let units: UnitSystem
    var limit: Int = 6
    var edgePadding: CGFloat = 14
    var cellPadding: CGFloat = 14
    var glyphHeight: CGFloat = 44

    var body: some View {
        let recordLifts = Set(summary.records.map(\.exerciseId))
        // A workout logged in one unit reads in it, whatever the viewer's own units.
        let unit = summary.weightUnit ?? units.weightUnit
        let shown = Array(summary.exercises.prefix(limit))
        let rows = stride(from: 0, to: shown.count, by: 3).map { Array(shown[$0 ..< min($0 + 3, shown.count)]) }
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                LiftRow(count: row.count, edgePadding: edgePadding, cellPadding: cellPadding) { slot, index in
                    let lift = row[index]
                    let heaviest = lift.sets.map { $0.weightKg ?? 0 }.max() ?? 0
                    switch slot {
                    case .name:
                        Text(verbatim: lift.exerciseName)
                            .font(KondisFont.bodyMedium)
                            .foregroundStyle(Palette.textMuted)
                            .lineLimit(2)
                    case .value:
                        HStack(spacing: 6) {
                            WeightFigure(
                                value: heaviest > 0
                                    ? StrengthUI.weightIn(heaviest, unit)
                                    : "\(lift.sets.map(\.reps).max() ?? 0) \(tr("strength_reps_unit"))",
                                size: 20
                            )
                            LiftBadge(
                                record: recordLifts.contains(lift.exerciseId),
                                yearRank: lift.yearRank,
                                year: summary.year
                            )
                        }
                    case .sets:
                        StrengthFlowLayout(horizontalSpacing: 12, verticalSpacing: 8) {
                            ForEach(
                                Array(SetRun.runs(lift.sets.map { (weightKg: $0.weightKg, reps: $0.reps) }).enumerated()),
                                id: \.offset
                            ) { _, run in
                                let caption = run.caption
                                let label = run.weightKg > 0
                                    ? "\(StrengthUI.weightIn(run.weightKg, unit)): \(caption)"
                                    : "\(caption) \(tr("strength_reps_unit"))"
                                VStack(alignment: .leading, spacing: 4) {
                                    SetGlyph(
                                        weightKg: run.weightKg,
                                        equipment: lift.equipment,
                                        barKg: lift.barKg,
                                        heaviestKg: heaviest,
                                        height: glyphHeight,
                                        unit: summary.weightUnit ?? "kg"
                                    )
                                    Text(verbatim: caption)
                                        .font(KondisFont.labelMedium)
                                        .foregroundStyle(Palette.textMuted)
                                }
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel(label)
                            }
                        }
                        .padding(.top, 4)
                        .padding(.bottom, 16)
                    }
                }
            }
            let more = summary.exercises.count - shown.count
            if more > 0 {
                Text(tr("strength_achievement_more", more))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
                    .padding(.leading, edgePadding)
                    .padding(.bottom, 12)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("strength_workout_lifts"))
    }
}

private enum LiftSlot: CaseIterable {
    case name, value, sets
}

/// Up to three lifts side by side in thirds of the width, like the stat strip, with a hairline between them.
/// Names, figures and drawings each line up across the row, as the web's subgrid does.
private struct LiftRow<Cell: View>: View {
    let count: Int
    let edgePadding: CGFloat
    let cellPadding: CGFloat
    @ViewBuilder let cell: (LiftSlot, Int) -> Cell

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(LiftSlot.allCases, id: \.self) { slot in
                HStack(alignment: .top, spacing: 0) {
                    ForEach(0 ..< 3, id: \.self) { column in
                        Group {
                            if column < count { cell(slot, column) } else { Color.clear.frame(height: 0) }
                        }
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                        .padding(.leading, column == 0 ? edgePadding : cellPadding)
                        .padding(.trailing, column == 2 ? edgePadding : cellPadding)
                    }
                }
            }
        }
        .background(
            GeometryReader { proxy in
                Path { path in
                    for column in 1 ..< max(count, 1) {
                        let x = proxy.size.width * CGFloat(column) / 3
                        path.move(to: CGPoint(x: x, y: 0))
                        path.addLine(to: CGPoint(x: x, y: proxy.size.height))
                    }
                }
                .stroke(Palette.border, lineWidth: 1)
            }
        )
    }
}

/// Every logged set, a panel per block. Given the finished workout's summary, each weighted set also gets its
/// drawing, lined up at the collar so heavier loads reach further across, and the block's heading carries the
/// heaviest weight with its record or medal for the year. A lift whose every set was a warm-up or a fail has no
/// place in the summary, so the drawing goes by the block's own equipment and bar.
struct LoggedSets: View {
    let blocks: [StrengthViewBlock]
    let summary: StrengthSummary
    let units: UnitSystem

    var body: some View {
        if blocks.isEmpty {
            Text(tr("strength_no_logged_sets"))
                .foregroundStyle(Palette.textMuted)
                .padding(.horizontal, 20)
        } else {
            let lifts = Dictionary(summary.exercises.map { ($0.exerciseId, $0) }, uniquingKeysWith: { first, _ in first })
            let recordLifts = Set(summary.records.map(\.exerciseId))
            let unit = summary.weightUnit ?? units.weightUnit
            VStack(spacing: 12) {
                ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                    let lift = block.exerciseId.flatMap { lifts[$0] }
                    let heaviest = heaviestKg(block.sets)
                    VStack(alignment: .leading, spacing: 0) {
                        StrengthFlowLayout(horizontalSpacing: 16, verticalSpacing: 4) {
                            Text(verbatim: block.exerciseName)
                                .font(KondisFont.titleMedium)
                            if let lift {
                                LiftBadge(
                                    record: block.exerciseId.map { recordLifts.contains($0) } ?? false,
                                    yearRank: lift.yearRank,
                                    year: summary.year,
                                    labelled: true
                                )
                                if heaviest > 0 { WeightFigure(value: StrengthUI.weightIn(heaviest, unit), size: 18) }
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        let numbers = workingNumbers(block.sets)
                        let look = setLook(block, lift: lift, heaviest: heaviest)
                        ForEach(Array(block.sets.enumerated()), id: \.offset) { index, set in
                            LoggedSetRow(set: set, working: numbers[index], look: look)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .kondisPanelBackground()
                }
            }
            .frame(maxWidth: .infinity)
        }
    }

    /// How a block's sets are drawn, from the block itself or, from an older server, the summary's lift.
    private func setLook(_ block: StrengthViewBlock, lift: StrengthSummaryLift?, heaviest: Double) -> SetLook? {
        guard let equipment = block.equipment ?? lift?.equipment else { return nil }
        return SetLook(
            equipment: equipment,
            barKg: block.equipment != nil ? block.barKg : lift?.barKg,
            heaviestKg: heaviest
        )
    }

    /// The heaviest set that counted, or for a lift only warmed up or failed, the heaviest set done.
    private func heaviestKg(_ sets: [StrengthViewSet]) -> Double {
        let counted = sets.filter { $0.kind != "warmup" && !$0.failed }.map { $0.weightKg ?? 0 }.max() ?? 0
        return counted > 0 ? counted : sets.map { $0.weightKg ?? 0 }.max() ?? 0
    }

    /// Each set's number among the working sets up to it, as the list numbers them.
    private func workingNumbers(_ sets: [StrengthViewSet]) -> [Int] {
        var working = 0
        return sets.map { set in
            if set.kind == "working" { working += 1 }
            return working
        }
    }
}

/// How a block's sets are drawn: its equipment, its bar and the weight its tallest column stands for.
private struct SetLook {
    let equipment: String
    let barKg: Double?
    let heaviestKg: Double
}

private struct LoggedSetRow: View {
    let set: StrengthViewSet
    let working: Int
    let look: SetLook?

    var body: some View {
        let record = !set.records.isEmpty
        let mark = record ? tr("strength_pr_badge")
            : set.kind == "warmup" ? tr("strength_warmup_abbr")
            : set.kind == "drop" ? tr("strength_drop_abbr")
            : String(working)
        let markLabel: String? = record ? tr("strength_record")
            : set.kind == "warmup" ? tr("strength_kind_warmup")
            : set.kind == "drop" ? tr("strength_kind_drop")
            : nil
        let markColor = record ? Palette.medalGold : Palette.textMuted
        VStack(spacing: 0) {
            Hairline()
            HStack(spacing: 12) {
                ZStack {
                    Circle().stroke(record ? markColor : Palette.border, lineWidth: 1)
                    if set.kind == "warmup", !record {
                        WarmupIcon(size: 18).foregroundStyle(markColor)
                    } else {
                        Text(verbatim: mark)
                            .font(KondisFont.labelMedium)
                            .foregroundStyle(markColor)
                    }
                }
                .frame(width: 32, height: 32)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(markLabel ?? mark)
                if let look {
                    SetGlyph(
                        weightKg: set.weightKg,
                        equipment: look.equipment,
                        barKg: look.barKg,
                        heaviestKg: look.heaviestKg,
                        height: 40,
                        unit: set.enteredUnit
                    )
                    .frame(minWidth: 72, alignment: .leading)
                    .opacity(set.kind == "warmup" || set.failed ? 0.55 : 1)
                }
                HStack(spacing: 8) {
                    // Each set as it was typed, so 135 lb stays 135 lb.
                    if let weight = set.weightKg { Text(verbatim: StrengthUI.weightIn(weight, set.enteredUnit)) }
                    if let reps = set.reps {
                        Text(verbatim: set.weightKg != nil ? "× \(reps)" : "\(reps) \(tr("strength_reps_unit"))")
                    }
                    if let distance = set.distanceM { Text(tr("strength_value_metres", StrengthUI.weightText(distance))) }
                    if let duration = set.durationSeconds { Text(verbatim: StrengthUI.clock(duration)) }
                }
                .font(KondisFont.custom(14, .medium))
                .frame(maxWidth: .infinity, alignment: .leading)
                if set.failed {
                    Text(tr("strength_fail"))
                        .font(KondisFont.custom(13, .semibold))
                        .foregroundStyle(Palette.danger)
                } else if set.maxReps {
                    Text(tr("strength_max_badge"))
                        .font(KondisFont.custom(13, .semibold))
                        .foregroundStyle(Palette.accentText)
                }
            }
            .frame(minHeight: 56)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
    }
}

/// The figure a lift's heaviest set uses on the card and the banner: its weight, most reps breaking a tie.
func heaviestSet(_ sets: [StrengthSummarySet]) -> StrengthSummarySet? {
    sets.filter { ($0.weightKg ?? 0) > 0 }.max { a, b in
        let left = a.weightKg ?? 0
        let right = b.weightKg ?? 0
        return left != right ? left < right : a.reps < b.reps
    }
}

/// The banner a strength workout earns on the card: its medal, what it says, and how many other lifts ranked.
struct StrengthBanner: Hashable {
    let rank: Int
    let record: Bool
    let text: String
    let more: Int
}

private let recordPriority = ["heaviest": 0, "e1rm": 1, "reps_at_weight": 2]

/// The workout's most notable record, a heavier lift beating a better estimate beating more reps. Without an
/// all-time record, the lift that ranks best this year, as a 5K that is only the year's best still gets a medal.
func strengthBanner(summary: StrengthSummary, units: UnitSystem) -> StrengthBanner? {
    let record = summary.records.min { a, b in
        let left = recordPriority[a.kind] ?? 3
        let right = recordPriority[b.kind] ?? 3
        return left != right ? left < right : a.weightKg > b.weightKg
    }
    var yearBest: (lift: StrengthSummaryLift, rank: Int, top: StrengthSummarySet)?
    if record == nil, summary.year != nil {
        yearBest = summary.exercises
            .compactMap { lift -> (lift: StrengthSummaryLift, rank: Int, top: StrengthSummarySet)? in
                guard let rank = lift.yearRank, let top = heaviestSet(lift.sets) else { return nil }
                return (lift, rank, top)
            }
            .min { a, b in a.rank != b.rank ? a.rank < b.rank : (a.top.weightKg ?? 0) > (b.top.weightKg ?? 0) }
    }
    guard let featured = record?.exerciseId ?? yearBest?.lift.exerciseId else { return nil }
    let unit = summary.weightUnit ?? units.weightUnit
    let others = Set(summary.records.map(\.exerciseId) + summary.exercises.filter { $0.yearRank != nil }.map(\.exerciseId))
    let more = others.subtracting([featured]).count
    if let record {
        let weight = StrengthUI.weightIn(record.weightKg, unit)
        let text = switch record.kind {
        case "reps_at_weight":
            tr("strength_achievement_reps", record.exerciseName, weight, record.reps)
        case "heaviest":
            tr("strength_achievement_heaviest", record.exerciseName, tr("strength_weight_times_reps", weight, record.reps))
        default:
            tr("strength_achievement_e1rm", record.exerciseName, tr("strength_weight_times_reps", weight, record.reps))
        }
        return StrengthBanner(rank: 1, record: true, text: text, more: more)
    }
    guard let best = yearBest, let year = summary.year else { return nil }
    let set = tr("strength_weight_times_reps", StrengthUI.weightIn(best.top.weightKg ?? 0, unit), best.top.reps)
    let text = best.rank == 1
        ? tr("strength_achievement_year", best.lift.exerciseName, year, set)
        : tr("strength_achievement_year_ranked", strengthOrdinal(best.rank), best.lift.exerciseName, year, set)
    return StrengthBanner(rank: best.rank, record: false, text: text, more: more)
}

/// Views laid out in rows, wrapping to the next row when one is full, as Compose's FlowRow does. Each row is
/// centred vertically.
struct StrengthFlowLayout: Layout {
    var horizontalSpacing: CGFloat = 8
    var verticalSpacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.map(\.height).reduce(0, +) + verticalSpacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: proposal.width.map { min($0, width) } ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        var y = bounds.minY
        for row in arrange(subviews, width: bounds.width) {
            var x = bounds.minX
            for (index, size) in zip(row.indices, row.sizes) {
                subviews[index].place(
                    at: CGPoint(x: x, y: y + (row.height - size.height) / 2),
                    proposal: ProposedViewSize(size)
                )
                x += size.width + horizontalSpacing
            }
            y += row.height + verticalSpacing
        }
    }

    private struct Row {
        var indices: [Int] = []
        var sizes: [CGSize] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for index in subviews.indices {
            var size = subviews[index].sizeThatFits(.unspecified)
            size.width = min(size.width, width)
            let needed = current.indices.isEmpty ? size.width : current.width + horizontalSpacing + size.width
            if !current.indices.isEmpty, needed > width {
                rows.append(current)
                current = Row()
            }
            current.width = current.indices.isEmpty ? size.width : current.width + horizontalSpacing + size.width
            current.height = max(current.height, size.height)
            current.indices.append(index)
            current.sizes.append(size)
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}
