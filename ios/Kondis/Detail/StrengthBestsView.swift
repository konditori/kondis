import KondisCore
import SwiftUI

/// A lift's records on best efforts, as the Android client's StrengthBestsViewModel: the lifts to pick from
/// (`GET /strength/bests`) and the chosen lift's detail (`GET /strength/exercises/{id}`).
@Observable
final class StrengthBestsModel {
    private(set) var lifts: [LiftChoice] = []
    private(set) var detail: ExerciseDetail?
    /// The points of the lift's progress chart, by the heaviest weight and by the estimated max. Worked out once
    /// per load, since each has a date to parse.
    private(set) var weights: [StrengthChartPoint] = []
    private(set) var estimates: [StrengthChartPoint] = []
    private(set) var loading = true
    private(set) var error: ActionError?
    private let app: AppModel
    /// Bumped by every load, so an older one that finishes late cannot overwrite a newer one.
    private var generation = 0

    init(app: AppModel = .shared) { self.app = app }

    /// Loads [exerciseId], or with none, the lift trained most lately, which the API lists first.
    func load(exerciseId: String?) async {
        generation += 1
        let current = generation
        loading = true
        error = nil
        do {
            let api = try await app.api()
            async let picked = Self.detail(api: api, id: exerciseId)
            // The picker is an extra: the lift still shows when the list fails.
            async let bests = Self.bests(api: api)
            let list = await bests
            var loaded = try await picked
            if loaded == nil, let first = liftChoices(list, showing: nil).first {
                loaded = try await api.strengthExerciseDetail(id: first.id)
            }
            guard current == generation else { return }
            if list == nil, loaded == nil { throw StrengthBestsUnavailable() }
            lifts = liftChoices(list, showing: loaded)
            detail = loaded
            weights = loaded.map { strengthProgress($0, byWeight: true) } ?? []
            estimates = loaded.map { strengthProgress($0, byWeight: false) } ?? []
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not load strength best efforts", error)
            guard current == generation else { return }
            self.error = error.toActionError("could_not_load_best_efforts")
        }
        if current == generation { loading = false }
    }

    private nonisolated static func detail(api: KondisAPI, id: String?) async throws -> ExerciseDetail? {
        guard let id else { return nil }
        return try await api.strengthExerciseDetail(id: id)
    }

    private nonisolated static func bests(api: KondisAPI) async -> [LiftBests]? {
        do {
            return try await api.strengthBests()
        } catch {
            if !isCancellation(error) { logFailure("Could not load the lift list", error) }
            return nil
        }
    }
}

private nonisolated struct StrengthBestsUnavailable: Error {}

/// The strength tab of best efforts, as the Android client's StrengthBestsScreen: the lift picker, the
/// heaviest lift and estimated maxes, rep records, then the progress chart over the past workouts a page at a
/// time. The chart pins under the navigation bar while the past workouts scroll under it, and the two follow
/// each other as Run and Ride's chart and history do, through the screen's `sync`.
struct StrengthBestsSections: View {
    let model: StrengthBestsModel
    let units: UnitSystem
    let sync: BestEffortsSync
    let onSelect: (String) -> Void

    @State private var shown = StrengthBestsSections.pageSize
    @State private var byWeight = true

    private static let pageSize = 20

    var body: some View {
        let detail = model.detail
        if !model.lifts.isEmpty {
            ChoiceChips(
                label: tr("strength_lift"),
                choices: model.lifts.map { ChipChoice(key: $0.id, label: $0.name) },
                selected: detail?.exercise.id,
                identifier: "best-efforts-lift",
                onSelect: onSelect
            )
        }
        if let error = model.error {
            BestEffortsErrorLine(error: error)
        }
        if let detail {
            content(detail)
        } else if model.loading {
            ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
        } else if model.error == nil {
            NoLifts()
        }
    }

    /// The lift's sections as separate views of the screen's lazy stack, so the chart's section can pin.
    @ViewBuilder
    private func content(_ detail: ExerciseDetail) -> some View {
        let unit = units.weightUnit
        // A bodyweight lift only records the added load, so an estimated max of it means nothing.
        let added = isAddedWeight(detail.exercise)
        let weight = added || byWeight
        let charted = weight ? model.weights : model.estimates
        VStack(alignment: .leading, spacing: 0) {
            if let heaviest = detail.heaviest {
                BestEffortSection(title: tr("strength_records_heading"))
                RecordsPanel(detail: detail, heaviest: heaviest, added: added, unit: unit)
            }
            if !detail.repMaxes.isEmpty {
                BestEffortSection(title: tr("strength_rep_maxes"), note: tr("strength_rep_maxes_note"))
                RepRecords(repMaxes: detail.repMaxes, added: added, unit: unit)
            }
            if charted.count >= 2 {
                progressHeading(weight: weight, added: added)
            }
        }
        .onChange(of: detail.exercise.id) {
            shown = Self.pageSize
            byWeight = true
        }
        if charted.count >= 2 {
            Section {
                pastWorkouts(detail, added: added, unit: unit, synced: true)
            } header: {
                KondisPanel {
                    ProgressChart(
                        points: charted.map(\.point),
                        formatValue: { weight ? liftedWeight($0, added: added, unit: unit) : estimateIn($0, unit) },
                        formatTick: { (added ? "+" : "") + estimateIn($0, unit) },
                        formatDate: { formatDate($0, template: "yMMMd") },
                        link: sync.chart
                    )
                    .padding(16)
                }
                .padding(.horizontal, 16)
                .pinnedChart(sync)
                .modifier(PagesWithChart(sync: sync, charted: charted) { show($0, in: detail) })
            }
            // Another lift or measure is another chart: the sync starts over.
            .onChange(of: charted.map(\.workoutId) + [weight ? "weight" : "e1rm"], initial: true) { _, key in
                sync.reset(charted: Array(key.dropLast()))
            }
        } else {
            pastWorkouts(detail, added: added, unit: unit, synced: false)
        }
    }

    /// Shows whole pages down to the workout `id`.
    private func show(_ id: String, in detail: ExerciseDetail) {
        guard let index = detail.sessions.firstIndex(where: { $0.workoutId == id }), index >= shown else { return }
        shown = (index / Self.pageSize + 1) * Self.pageSize
    }

    /// The chart's title, of the estimated max or of the heaviest weight lifted per workout, and the switch
    /// between them. A bodyweight lift has no estimated max, so it only gets the weight.
    private func progressHeading(weight: Bool, added: Bool) -> some View {
        HStack(spacing: 12) {
            Text(tr(weight ? "strength_heaviest_per_workout" : "strength_e1rm_label"))
                .font(KondisFont.titleLarge)
                .foregroundStyle(Palette.text)
                .accessibilityAddTraits(.isHeader)
                .frame(maxWidth: .infinity, alignment: .leading)
            if !added {
                MeasureSwitch(byWeight: byWeight) { byWeight = $0 }
            }
        }
        .padding(.leading, 20)
        .padding(.trailing, 16)
        .padding(.top, 28)
        .padding(.bottom, 10)
    }

    /// The past workouts a page at a time; `synced` under the pinned chart, keeping the sync told where each is.
    private func pastWorkouts(_ detail: ExerciseDetail, added: Bool, unit: String, synced: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            BestEffortSection(title: tr("strength_history"))
            if detail.sessions.isEmpty {
                Text(tr("strength_history_empty"))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
                    .padding(.horizontal, 20)
            } else {
                let estimates = Dictionary(
                    detail.e1rmSeries.map { ($0.workoutId, $0.e1rm) },
                    uniquingKeysWith: { first, _ in first }
                )
                KondisPanel {
                    ForEach(Array(detail.sessions.prefix(shown).enumerated()), id: \.offset) { index, session in
                        if index > 0 { Hairline().padding(.leading, 16) }
                        let row = SessionRow(
                            session: session,
                            e1rm: added ? nil : estimates[session.workoutId],
                            added: added,
                            unit: unit
                        )
                        if synced {
                            SyncedRow(id: session.workoutId, sync: sync) { row }
                        } else {
                            row
                        }
                    }
                }
                .padding(.horizontal, 16)
                if detail.sessions.count > shown {
                    KondisTextButton(onClick: { shown += Self.pageSize }) {
                        Text(tr("show_more")).font(KondisFont.labelLarge)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 8)
                    .accessibilityIdentifier("strength-bests-show-more")
                }
            }
        }
    }
}

/// Shows more past workouts as the chart is dragged toward older ones. It is a modifier of its own because the
/// chart's position changes on every frame of a scroll: read in the sections' body, it would lay out the whole
/// chart and the past workouts again each time.
private struct PagesWithChart: ViewModifier {
    let sync: BestEffortsSync
    /// The chart's points, at least one.
    let charted: [StrengthChartPoint]
    /// Shows the past workouts down to this one.
    let show: (_ workoutId: String) -> Void

    /// More than a screenful of past workouts under the pinned chart.
    private static let lookahead = 8

    func body(content: Content) -> some View {
        content
            // While the chart is dragged toward older workouts, show the next page a screenful before the list
            // runs out of rows to follow it with.
            .onChange(of: sync.chart.position) { _, position in
                guard sync.leader == .chart, let position else { return }
                let below = Int(position.rounded(.down)) - Self.lookahead
                show(charted[min(max(below, 0), charted.count - 1)].workoutId)
            }
            // The chart was dragged to a workout beyond those shown: show down to it.
            .onChange(of: sync.wanted) { _, id in
                if let id { show(id) }
            }
    }
}

private struct NoLifts: View {
    var body: some View {
        KondisPanel {
            VStack(spacing: 0) {
                Image(systemName: "dumbbell")
                    .font(.system(size: 26))
                    .foregroundStyle(Palette.textMuted)
                Text(tr("strength_no_lifts"))
                    .font(KondisFont.titleMedium)
                    .foregroundStyle(Palette.text)
                    .padding(.top, 12)
                Text(tr("strength_no_lifts_description"))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
                    .multilineTextAlignment(.center)
                    .padding(.top, 4)
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24)
            .padding(.vertical, 32)
        }
        .padding(.horizontal, 16)
        .padding(.top, 24)
    }
}

/// Opens the workout's activity when it has one; otherwise just shows [content].
private struct WorkoutLink<Content: View>: View {
    let activityId: String?
    @ViewBuilder var content: Content

    var body: some View {
        if let activityId {
            NavigationLink(value: Route.activity(id: activityId)) {
                content.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            content
        }
    }
}

/// The heaviest lift, drawn as the loaded bar when it was a barbell, over the best and latest estimated max.
/// Each part opens the workout it came from.
private struct RecordsPanel: View {
    let detail: ExerciseDetail
    let heaviest: ExerciseLift
    let added: Bool
    let unit: String

    var body: some View {
        KondisPanel {
            WorkoutLink(activityId: heaviest.activityId) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 6) {
                            Image(systemName: "trophy.fill")
                                .resizable()
                                .scaledToFit()
                                .frame(width: 18, height: 18)
                                .foregroundStyle(Palette.medalGold)
                            Text(tr("strength_heaviest_lift"))
                                .font(KondisFont.labelLarge)
                                .foregroundStyle(Palette.medalGold)
                        }
                        BigWeight(value: liftedWeight(heaviest.weightKg, added: added, unit: unit), suffix: "× \(heaviest.reps)")
                            .padding(.top, 6)
                        Text(verbatim: formatDate(heaviest.achievedAt))
                            .font(KondisFont.bodyMedium)
                            .foregroundStyle(Palette.textMuted)
                            .padding(.top, 4)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    SetGlyph(
                        weightKg: heaviest.weightKg,
                        equipment: detail.exercise.equipment,
                        barKg: detail.exercise.preference?.barKg ?? 20,
                        heaviestKg: heaviest.weightKg,
                        height: 64,
                        unit: unit
                    )
                }
                .padding(.leading, 16)
                .padding(.trailing, 16)
                .padding(.top, 14)
                .padding(.bottom, 16)
            }
            if !added, let best = detail.bestE1rm, let bestValue = best.e1rm {
                Hairline()
                HStack(spacing: 0) {
                    WorkoutLink(activityId: best.activityId) {
                        EstimateCell(
                            label: tr("strength_best_e1rm"),
                            value: estimateIn(bestValue, unit),
                            note: tr(
                                "strength_from_set",
                                tr("strength_weight_times_reps", weightIn(best.weightKg, unit), best.reps)
                            ),
                            date: best.achievedAt
                        )
                    }
                    if let latest = latestE1rm(detail) {
                        VerticalHairline()
                        WorkoutLink(activityId: latest.activityId) {
                            EstimateCell(
                                label: tr("strength_latest_e1rm"),
                                value: estimateIn(latest.e1rm, unit),
                                note: tr("strength_percent_of_best", percentOfBest(latest.e1rm, best: bestValue)),
                                date: latest.startedAt
                            )
                        }
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 16)
    }
}

/// A weight with its unit muted, and what follows it, such as "× 3", smaller still.
private struct BigWeight: View {
    let value: String
    var suffix: String?

    var body: some View {
        Text(figure)
            .font(KondisFont.displaySmall)
            .foregroundStyle(Palette.text)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }

    private var figure: AttributedString {
        let parts = splitUnit(value)
        var text = AttributedString(parts.number)
        let small = KondisFont.custom(18, .semibold, relativeTo: .headline)
        if let unit = parts.unit {
            var unitText = AttributedString(" \(unit)")
            unitText.font = small
            unitText.foregroundColor = Palette.textMuted
            text.append(unitText)
        }
        if let suffix {
            var suffixText = AttributedString("  \(suffix)")
            suffixText.font = small
            suffixText.foregroundColor = Palette.text
            text.append(suffixText)
        }
        return text
    }
}

private struct EstimateCell: View {
    let label: String
    let value: String
    let note: String
    let date: String

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(label)
                .font(KondisFont.labelMedium)
                .foregroundStyle(Palette.textMuted)
                .lineLimit(1)
            BigWeight(value: value).padding(.top, 4)
            Text(note)
                .font(KondisFont.bodySmall)
                .foregroundStyle(Palette.text)
                .lineLimit(1)
                .padding(.top, 4)
            Text(verbatim: formatDate(date))
                .font(KondisFont.bodySmall)
                .foregroundStyle(Palette.textMuted)
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// A segmented switch between the estimated max and the weight lifted.
private struct MeasureSwitch: View {
    let byWeight: Bool
    let onChange: (Bool) -> Void

    var body: some View {
        HStack(spacing: 0) {
            segment(tr("strength_weight"), weight: true)
            segment(tr("strength_e1rm_short"), weight: false)
        }
        .padding(2)
        .background(RoundedRectangle(cornerRadius: Radius.control).fill(Palette.surfaceMuted))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Palette.border, lineWidth: 1))
    }

    private func segment(_ label: String, weight: Bool) -> some View {
        let selected = byWeight == weight
        return Button { onChange(weight) } label: {
            Text(label)
                .font(KondisFont.labelMedium)
                .foregroundStyle(selected ? Palette.text : Palette.textMuted)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .frame(minHeight: 36)
                .background {
                    if selected {
                        RoundedRectangle(cornerRadius: 5).fill(Palette.surface)
                            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Palette.border, lineWidth: 1))
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct RepRecords: View {
    let repMaxes: [ExerciseLift]
    let added: Bool
    let unit: String

    var body: some View {
        KondisPanel {
            ForEach(Array(repMaxes.enumerated()), id: \.offset) { index, best in
                if index > 0 { Hairline().padding(.leading, 16) }
                WorkoutLink(activityId: best.activityId) {
                    HStack(spacing: 0) {
                        Text(tr("strength_rep_max", best.reps))
                            .font(KondisFont.labelLarge)
                            .foregroundStyle(Palette.textMuted)
                            .frame(width: 56, alignment: .leading)
                        Text(verbatim: liftedWeight(best.weightKg, added: added, unit: unit))
                            .font(KondisFont.titleMedium)
                            .foregroundStyle(Palette.text)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(verbatim: formatDate(best.achievedAt))
                            .font(KondisFont.bodyMedium)
                            .foregroundStyle(Palette.textMuted)
                        RowChevron(visible: best.activityId != nil)
                    }
                    .padding(.leading, 16)
                    .padding(.vertical, 12)
                    .padding(.trailing, 8)
                }
            }
        }
        .padding(.horizontal, 16)
    }
}

/// A past workout: when, its name, the records it set, its sets as lifters write them and its estimated max.
private struct SessionRow: View {
    let session: ExerciseSession
    let e1rm: Double?
    let added: Bool
    let unit: String

    var body: some View {
        let warmups = session.sets.filter { $0.kind == "warmup" }.count
        WorkoutLink(activityId: session.activityId) {
            HStack(spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: formatWeekdayDate(session.startedAt))
                        .font(KondisFont.titleSmall)
                        .foregroundStyle(Palette.text)
                    Text(verbatim: session.workoutName)
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                        .lineLimit(1)
                    if !session.records.isEmpty {
                        StrengthFlowLayout(horizontalSpacing: 6, verticalSpacing: 4) {
                            ForEach(session.records, id: \.self) { kind in RecordTag(kind: kind) }
                        }
                        .padding(.top, 6)
                    }
                    StrengthFlowLayout(horizontalSpacing: 12, verticalSpacing: 4) {
                        ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                            Text(groupText(group))
                                .font(KondisFont.bodySmall)
                                .strikethrough(group.failed)
                        }
                        if warmups > 0 {
                            Text(tr("strength_warmups_count", warmups))
                                .font(KondisFont.bodySmall)
                                .foregroundStyle(Palette.textMuted)
                        }
                    }
                    .padding(.top, 6)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let e1rm {
                    VStack(alignment: .trailing, spacing: 0) {
                        Text(verbatim: estimateIn(e1rm, unit))
                            .font(KondisFont.titleMedium)
                            .foregroundStyle(Palette.text)
                        Text(tr("strength_e1rm_short"))
                            .font(KondisFont.bodySmall)
                            .foregroundStyle(Palette.textMuted)
                    }
                    .padding(.leading, 12)
                }
                RowChevron(visible: session.activityId != nil)
            }
            .padding(.leading, 16)
            .padding(.vertical, 12)
            .padding(.trailing, 8)
        }
    }

    /// Runs of identical sets, read as one line each: "75 kg × 5 · 3 sets".
    private var groups: [StrengthSetGroup] {
        strengthSetGroups(session.sets) { setLabel($0) }
    }

    private func groupText(_ group: StrengthSetGroup) -> AttributedString {
        var text = AttributedString(group.label)
        text.foregroundColor = Palette.text
        if group.count > 1 {
            var count = AttributedString(" · \(tr("strength_sets_count", group.count))")
            count.foregroundColor = Palette.textMuted
            text.append(count)
        }
        return text
    }

    private func setLabel(_ set: ExerciseSessionSet) -> String {
        var parts: [String] = []
        if let kg = set.weightKg, let reps = set.reps {
            parts.append(tr("strength_weight_times_reps", liftedWeight(kg, added: added, unit: unit), reps))
        } else if let kg = set.weightKg {
            parts.append(liftedWeight(kg, added: added, unit: unit))
        } else if let reps = set.reps {
            parts.append(tr("strength_reps_value", reps))
        }
        if let seconds = set.durationSeconds { parts.append(StrengthUI.clock(seconds)) }
        if let rir = set.rir {
            parts.append(tr("strength_rir_value", rir))
        } else if let rpe = set.rpe {
            parts.append(tr("strength_rpe_value", weightText(rpe)))
        }
        return parts.joined(separator: " ")
    }
}

/// A record the session set, with a gold medal.
private struct RecordTag: View {
    let kind: String

    var body: some View {
        let label = switch kind {
        case "heaviest": tr("strength_record_kind_heaviest")
        case "e1rm": tr("strength_record_kind_e1rm")
        default: tr("strength_record_kind_reps")
        }
        HStack(spacing: 4) {
            MedalIcon(tint: Palette.medalGold).frame(width: 11, height: 13)
            Text(label)
                .font(KondisFont.labelSmall)
                .foregroundStyle(Palette.medalGold)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .background(RoundedRectangle(cornerRadius: 4).fill(Palette.surfaceMuted))
    }
}

/// A weight lifted; for a bodyweight lift the weight added, or "Bodyweight" when nothing was added.
private func liftedWeight(_ kg: Double, added: Bool, unit: String) -> String {
    liftWeight(kg, added: added, unit: unit, bodyweight: tr("strength_bodyweight"))
}
