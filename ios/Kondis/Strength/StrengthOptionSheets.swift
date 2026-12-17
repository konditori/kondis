import KondisCore
import SwiftUI

private let rpeValues: [Double] = (12 ... 20).map { Double($0) / 2 }
private let rirValues: [Int] = Array(0 ... 5)

/// Everything about one set, as StrengthLog lays it out: how it compares with earlier workouts, its type,
/// whether it went to max reps or failed, how hard it was, a comment, and moving or deleting it.
struct SetOptionsSheet: View {
    let exerciseName: String
    let title: String
    let set: StrengthSet
    let stats: LiftStats?
    let showPlates: Bool
    let canMoveUp: Bool
    let canMoveDown: Bool
    let onChange: (StrengthSet) -> Void
    let onPlates: () -> Void
    let onMove: (_ up: Bool) -> Void
    let onDelete: () -> Void
    let onClose: () -> Void

    @State private var comment = false
    // Which scale the lifter rates on. It starts from the set's value but is kept here, so picking RPE shows
    // its numbers before one is chosen.
    @State private var effortScale: String?

    init(
        exerciseName: String,
        title: String,
        set: StrengthSet,
        stats: LiftStats?,
        openScale: String?,
        showPlates: Bool,
        canMoveUp: Bool,
        canMoveDown: Bool,
        onChange: @escaping (StrengthSet) -> Void,
        onPlates: @escaping () -> Void,
        onMove: @escaping (_ up: Bool) -> Void,
        onDelete: @escaping () -> Void,
        onClose: @escaping () -> Void
    ) {
        self.exerciseName = exerciseName
        self.title = title
        self.set = set
        self.stats = stats
        self.showPlates = showPlates
        self.canMoveUp = canMoveUp
        self.canMoveDown = canMoveDown
        self.onChange = onChange
        self.onPlates = onPlates
        self.onMove = onMove
        self.onDelete = onDelete
        self.onClose = onClose
        _effortScale = State(initialValue: openScale)
    }

    var body: some View {
        NavigationStack {
            Form {
                if let stats {
                    Section {
                        SetStatsRows(stats: stats, set: set)
                    } header: {
                        Text(tr("strength_stats_title"))
                    }
                }
                Section {
                    StrengthChoice(
                        options: ["working", "warmup", "drop"],
                        selected: set.kind,
                        label: { tr("strength_type_\($0)") },
                        onSelect: { kind in change { $0.kind = kind } }
                    )
                    .accessibilityIdentifier("strength-set-kind")
                    LabelledChoice(label: tr("strength_effort")) {
                        StrengthChoice(
                            options: ["off", "max", "fail"],
                            selected: set.failed ? "fail" : set.maxReps ? "max" : "off",
                            label: { option in
                                switch option {
                                case "max": tr("strength_max_reps")
                                case "fail": tr("strength_fail")
                                default: tr("strength_off")
                                }
                            },
                            onSelect: { effort in
                                change {
                                    $0.maxReps = effort == "max"
                                    $0.failed = effort == "fail"
                                }
                            }
                        )
                        .accessibilityIdentifier("strength-set-effort")
                    }
                    LabelledChoice(label: tr("strength_rpe_rir")) {
                        StrengthChoice(
                            options: ["off", "rpe", "rir"],
                            selected: effortScale ?? "off",
                            label: { option in
                                switch option {
                                case "rpe": tr("strength_rpe")
                                case "rir": tr("strength_rir")
                                default: tr("strength_off")
                                }
                            },
                            onSelect: { scale in
                                effortScale = scale == "off" ? nil : scale
                                // A set is rated on one scale at a time, so switching clears the other.
                                let rpe = scale == "rpe" ? set.rpe : nil
                                let rir = scale == "rir" ? set.rir : nil
                                if rpe != set.rpe || rir != set.rir {
                                    change {
                                        $0.rpe = rpe
                                        $0.rir = rir
                                    }
                                }
                            }
                        )
                        .accessibilityIdentifier("strength-set-scale")
                    }
                    if effortScale == "rpe" {
                        ValueChips(values: rpeValues, current: set.rpe, text: { StrengthUI.weightText($0) }) { value in
                            change {
                                $0.rpe = set.rpe == value ? nil : value
                                $0.rir = nil
                            }
                        }
                    } else if effortScale == "rir" {
                        ValueChips(values: rirValues, current: set.rir, text: { String($0) }) { value in
                            change {
                                $0.rir = set.rir == value ? nil : value
                                $0.rpe = nil
                            }
                        }
                    }
                } header: {
                    Text(verbatim: title)
                }
                Section {
                    Button { comment = true } label: {
                        OptionRow(systemImage: "text.alignleft", label: tr("strength_set_comment"), detail: set.note)
                    }
                    .accessibilityIdentifier("strength-set-comment")
                    if showPlates {
                        Button(action: onPlates) {
                            OptionRow(systemImage: "scalemass", label: tr("strength_plates_title"))
                        }
                        .accessibilityIdentifier("strength-set-plates")
                    }
                    MoveRow(label: tr("strength_move_set"), canMoveUp: canMoveUp, canMoveDown: canMoveDown, onMove: onMove)
                }
                Section {
                    Button(role: .destructive, action: onDelete) {
                        OptionRow(systemImage: "trash", label: tr("strength_delete_set"), danger: true)
                    }
                    .accessibilityIdentifier("strength-delete-set")
                }
            }
            .optionSheetStyle(title: exerciseName, onClose: onClose)
        }
        .commentDialog(title: tr("strength_set_comment"), isPresented: $comment, initial: set.note) { note in
            change { $0.note = note }
        }
        .presentationDetents([.medium, .large])
    }

    private func change(_ edit: (inout StrengthSet) -> Void) {
        var changed = set
        edit(&changed)
        onChange(changed)
    }
}

/// A set's numbers against the lifter's history: its estimated max, with the reps in reserve counted when an
/// effort is logged, its share of the best estimate, and the most reps done before at its weight.
private struct SetStatsRows: View {
    let stats: LiftStats
    let set: StrengthSet

    var body: some View {
        let unit = set.enteredUnit
        let numbers = stats.stats
        if let e1rm = numbers.e1rm {
            StatRow(label: tr("strength_e1rm_short"), value: StrengthUI.estimate(e1rm, unit))
        }
        if let effort = numbers.effortE1rm {
            let label = set.rir.map { tr("strength_stats_e1rm_rir", String($0)) }
                ?? tr("strength_stats_e1rm_rpe", KondisCore.effortNumber(set.rpe ?? 10))
            StatRow(label: label, value: StrengthUI.estimate(effort, unit))
        }
        if stats.hasHistory {
            if let percent = numbers.percentOfBest {
                StatRow(label: tr("strength_stats_of_best"), value: tr("strength_stats_percent", String(percent)))
            }
            StatRow(
                label: tr("strength_stats_best_reps", StrengthUI.weightIn(stats.weightKg, unit)),
                value: numbers.bestReps.map { String($0) } ?? tr("strength_stats_none_yet")
            )
        } else {
            Text(tr("strength_stats_new_lift"))
                .font(KondisFont.bodySmall)
                .foregroundStyle(Palette.textMuted)
        }
    }
}

private struct StatRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(verbatim: label)
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.textMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(verbatim: value)
                .font(KondisFont.custom(16, .semibold))
                .monospacedDigit()
                .foregroundStyle(Palette.text)
        }
        .accessibilityElement(children: .combine)
    }
}

/// An exercise's warm-ups, comment, its own rest time, its place in the workout, and removing it.
struct ExerciseOptionsSheet: View {
    let exerciseName: String
    let block: StrengthBlock
    /// "Warm up to 140 kg", or nil when there are no warm-ups to add.
    let warmupLabel: String?
    let onWarmUp: () -> Void
    let defaultRestSeconds: Int
    let canMoveUp: Bool
    let canMoveDown: Bool
    let onChange: (StrengthBlock) -> Void
    let onMove: (_ up: Bool) -> Void
    let onRemove: () -> Void
    let onClose: () -> Void

    @State private var comment = false

    var body: some View {
        let rest = block.restSeconds ?? defaultRestSeconds
        NavigationStack {
            Form {
                Section {
                    if let warmupLabel {
                        Button(action: onWarmUp) {
                            OptionRow(systemImage: "stairs", label: warmupLabel)
                        }
                        .accessibilityIdentifier("strength-warm-up")
                    }
                    Button { comment = true } label: {
                        OptionRow(systemImage: "text.alignleft", label: tr("strength_exercise_comment"), detail: block.note)
                    }
                    .accessibilityIdentifier("strength-exercise-comment")
                    HStack(spacing: 8) {
                        Image(systemName: "timer")
                            .foregroundStyle(Palette.textMuted)
                            .frame(width: 24)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(tr("strength_rest_exercise"))
                            if block.restSeconds == nil {
                                Text(tr("strength_rest_default"))
                                    .font(KondisFont.bodySmall)
                                    .foregroundStyle(Palette.textMuted)
                            } else {
                                Button(tr("strength_rest_reset")) { change { $0.restSeconds = nil } }
                                    .buttonStyle(.borderless)
                                    .font(KondisFont.bodySmall)
                                    .foregroundStyle(Palette.accentText)
                                    .accessibilityIdentifier("strength-rest-reset")
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Button(tr("strength_rest_less_15")) { change { $0.restSeconds = max(rest - 15, 0) } }
                            .buttonStyle(.borderless)
                            .foregroundStyle(Palette.accentText)
                            .accessibilityIdentifier("strength-rest-less-15")
                        Text(verbatim: StrengthUI.clock(rest))
                            .font(KondisFont.titleMedium)
                            .monospacedDigit()
                        Button(tr("strength_rest_more_15")) { change { $0.restSeconds = min(rest + 15, 3600) } }
                            .buttonStyle(.borderless)
                            .foregroundStyle(Palette.accentText)
                            .accessibilityIdentifier("strength-rest-more-15")
                    }
                    .frame(minHeight: 44)
                    MoveRow(
                        label: tr("strength_move_exercise"),
                        canMoveUp: canMoveUp,
                        canMoveDown: canMoveDown,
                        onMove: onMove
                    )
                }
                Section {
                    Button(role: .destructive, action: onRemove) {
                        OptionRow(systemImage: "trash", label: tr("strength_remove_exercise"), danger: true)
                    }
                    .accessibilityIdentifier("strength-remove-exercise")
                }
            }
            .optionSheetStyle(title: exerciseName, onClose: onClose)
        }
        .commentDialog(title: tr("strength_exercise_comment"), isPresented: $comment, initial: block.note) { note in
            change { $0.note = note }
        }
        .presentationDetents([.medium, .large])
    }

    private func change(_ edit: (inout StrengthBlock) -> Void) {
        var changed = block
        edit(&changed)
        onChange(changed)
    }
}

/// Edits a comment. Saving an empty one removes it.
struct CommentDialog: ViewModifier {
    let title: String
    @Binding var isPresented: Bool
    let initial: String?
    let onSave: (String?) -> Void

    @State private var text = ""

    func body(content: Content) -> some View {
        content
            .alert(title, isPresented: $isPresented) {
                TextField(tr("strength_comment_hint"), text: $text, axis: .vertical)
                    .lineLimit(1 ... 4)
                    .accessibilityIdentifier("strength-comment-field")
                Button(tr("strength_save_comment")) {
                    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    onSave(trimmed.isEmpty ? nil : String(trimmed.prefix(1000)))
                }
                Button(tr("close"), role: .cancel) {}
            }
            .onChange(of: isPresented) { _, shown in if shown { text = initial ?? "" } }
    }
}

extension View {
    func commentDialog(
        title: String,
        isPresented: Binding<Bool>,
        initial: String?,
        onSave: @escaping (String?) -> Void
    ) -> some View {
        modifier(CommentDialog(title: title, isPresented: isPresented, initial: initial, onSave: onSave))
    }

    /// An options sheet's look: the exercise as its title, a close button, on the page background.
    fileprivate func optionSheetStyle(title: String, onClose: @escaping () -> Void) -> some View {
        scrollContentBackground(.hidden)
            .background(Palette.page.ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { onClose() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(tr("close"))
                }
            }
    }
}

private struct LabelledChoice<Content: View>: View {
    let label: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: label)
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.textMuted)
            content
        }
        .padding(.vertical, 4)
    }
}

/// A row of values to pick one of, the chosen one filled; picking it again clears it.
private struct ValueChips<Value: Hashable>: View {
    let values: [Value]
    let current: Value?
    let text: (Value) -> String
    let onPick: (Value) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(values, id: \.self) { value in
                    let chosen = value == current
                    Button { onPick(value) } label: {
                        Text(verbatim: text(value))
                            .font(KondisFont.custom(14, .semibold))
                            .foregroundStyle(chosen ? Palette.onAccent : Palette.text)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .background(Capsule().fill(chosen ? Palette.accent : Color.clear))
                            .overlay(Capsule().stroke(chosen ? Palette.accent : Palette.borderStrong, lineWidth: 1))
                    }
                    .buttonStyle(.borderless)
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                }
            }
            .padding(.vertical, 2)
        }
    }
}

private struct OptionRow: View {
    let systemImage: String
    let label: String
    var detail: String?
    var danger = false

    var body: some View {
        HStack(spacing: 16) {
            Image(systemName: systemImage)
                .foregroundStyle(danger ? Palette.danger : Palette.textMuted)
                .frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: label)
                    .foregroundStyle(danger ? Palette.danger : Palette.text)
                if let detail {
                    Text(verbatim: detail)
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                        .lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}

private struct MoveRow: View {
    let label: String
    let canMoveUp: Bool
    let canMoveDown: Bool
    let onMove: (_ up: Bool) -> Void

    var body: some View {
        HStack {
            Text(verbatim: label)
                .padding(.leading, 40)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button { onMove(true) } label: { Image(systemName: "arrow.up").frame(width: 44, height: 44) }
                .buttonStyle(.borderless)
                .disabled(!canMoveUp)
                .accessibilityLabel(tr("strength_move_earlier"))
            Button { onMove(false) } label: { Image(systemName: "arrow.down").frame(width: 44, height: 44) }
                .buttonStyle(.borderless)
                .disabled(!canMoveDown)
                .accessibilityLabel(tr("strength_move_later"))
        }
    }
}
