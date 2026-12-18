import KondisCore
import SwiftUI

/// A lift's records on best efforts, as the Android client's StrengthBestsViewModel: the lifts to pick from
/// (`GET /strength/bests`) and the chosen lift's detail (`GET /strength/exercises/{id}`).
@Observable
final class StrengthBestsModel {
    private(set) var lifts: [LiftChoice] = []
    private(set) var detail: ExerciseDetail?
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
/// heaviest lift and estimated maxes, the progress chart, rep records and past workouts a page at a time.
struct StrengthBestsSections: View {
    let model: StrengthBestsModel
    let units: UnitSystem
    let onSelect: (String) -> Void

    @State private var shown = StrengthBestsSections.pageSize
    @State private var byWeight = false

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
                .onChange(of: detail.exercise.id) {
                    shown = Self.pageSize
                    byWeight = false
                }
        } else if model.loading {
            ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
        } else if model.error == nil {
            NoLifts()
        }
    }

    @ViewBuilder
    private func content(_ detail: ExerciseDetail) -> some View {
        let unit = units.weightUnit
        // A bodyweight lift only records the added load, so an estimated max of it means nothing.
        let added = isAddedWeight(detail.exercise)
        VStack(alignment: .leading, spacing: 0) {
            if let heaviest = detail.heaviest {
                BestEffortSection(title: tr("strength_records_heading"))
                RecordsPanel(detail: detail, heaviest: heaviest, added: added, unit: unit)
            }
            progress(detail, added: added, unit: unit)
            if !detail.repMaxes.isEmpty {
                BestEffortSection(title: tr("strength_rep_maxes"), note: tr("strength_rep_maxes_note"))
                RepRecords(repMaxes: detail.repMaxes, added: added, unit: unit)
            }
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
                        SessionRow(
                            session: session,
                            e1rm: added ? nil : estimates[session.workoutId],
                            added: added,
                            unit: unit
                        )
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

    /// The chart of estimated max, or of the heaviest weight lifted, per workout. A bodyweight lift has no
    /// estimated max, so it only gets the weight.
    @ViewBuilder
    private func progress(_ detail: ExerciseDetail, added: Bool, unit: String) -> some View {
        let weight = added || byWeight
        let points = strengthProgressPoints(detail, byWeight: weight)
        if points.count >= 2 {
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
            KondisPanel {
                ProgressChart(
                    points: points,
                    formatValue: { weight ? liftedWeight($0, added: added, unit: unit) : estimateIn($0, unit) },
                    formatTick: { (added ? "+" : "") + estimateIn($0, unit) },
                    formatDate: { formatDate($0, template: "yMMMd") }
                )
                .padding(16)
            }
            .padding(.horizontal, 16)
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
            segment(tr("strength_e1rm_short"), weight: false)
            segment(tr("strength_weight"), weight: true)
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
