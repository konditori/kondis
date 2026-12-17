import KondisCore
import SwiftUI

/// One exercise of the workout as a card: its name and options, its comment, "+ Warm-up", each set, and
/// "+ Set". Each set swipes away to delete it.
struct StrengthExerciseSection: View {
    let block: StrengthBlock
    let exercise: StrengthExercise?
    let records: (done: Set<String>, pending: Set<String>)
    /// The value of this exercise open on the keypad.
    let editing: (setId: String, field: String)?
    let onEdit: (StrengthSet, String) -> Void
    let onCheck: (StrengthSet) -> Void
    let onSetMenu: (StrengthSet) -> Void
    let onExerciseMenu: () -> Void
    let onAddSet: (String) -> Void
    let onDeleteSet: (StrengthSet) -> Void

    var body: some View {
        let working = block.sets.filter { $0.kind == "working" }
        Section {
            HStack(spacing: 8) {
                Text(verbatim: exercise?.name ?? "")
                    .font(KondisFont.titleLarge)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                Button(action: onExerciseMenu) {
                    Image(systemName: "ellipsis")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .foregroundStyle(Palette.text)
                .accessibilityLabel(tr("strength_exercise_options"))
                .accessibilityIdentifier("strength-exercise-options")
            }
            .strengthCardRow(top: 6)
            if let note = block.note {
                CommentLine(text: note)
                    .padding(.leading, 2)
                    .padding(.bottom, 4)
                    .strengthCardRow()
            }
            AddLine(label: tr("strength_add_warmup")) { onAddSet("warmup") }
                .strengthCardRow()
                .accessibilityIdentifier("strength-add-warmup")
            ForEach(block.sets, id: \.id) { set in
                StrengthSetRow(
                    set: set,
                    label: label(set, working: working),
                    record: records.done.contains(set.id),
                    pendingRecord: records.pending.contains(set.id),
                    exercise: exercise,
                    effortScale: StrengthUI.effortScale(set, block, exercise),
                    editing: editing?.setId == set.id ? editing?.field : nil,
                    onEdit: { field in onEdit(set, field) },
                    onCheck: { onCheck(set) },
                    onMenu: { onSetMenu(set) }
                )
                .id(set.id)
                .strengthCardRow()
                .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                    Button(role: .destructive) { onDeleteSet(set) } label: {
                        Label(tr("strength_delete_set"), systemImage: "trash")
                    }
                }
            }
            AddLine(label: tr("strength_add_set")) { onAddSet("working") }
                .strengthCardRow(bottom: 6)
                .accessibilityIdentifier("strength-add-set")
        }
    }

    /// The set's mark in its disc: its number among the working sets, "D" for a drop set, nothing for a
    /// warm-up, which shows its figure instead.
    private func label(_ set: StrengthSet, working: [StrengthSet]) -> String {
        switch set.kind {
        case "warmup": return ""
        case "drop": return tr("strength_drop_abbr")
        default: return String((working.firstIndex { $0.id == set.id } ?? -1) + 1)
        }
    }
}

/// "+ Warm-up" and "+ Set", sized like StrengthLog's: a full-size plus and body-size text.
struct AddLine: View {
    let label: String
    let onClick: () -> Void

    var body: some View {
        Button(action: onClick) {
            HStack(spacing: 12) {
                Image(systemName: "plus").font(.system(size: 22))
                Text(verbatim: label).font(KondisFont.custom(18))
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .foregroundStyle(Palette.accentText)
    }
}

struct StrengthSetRow: View {
    let set: StrengthSet
    let label: String
    let record: Bool
    let pendingRecord: Bool
    let exercise: StrengthExercise?
    /// "rpe" or "rir", the scale a target effort shows on.
    let effortScale: String
    let editing: String?
    let onEdit: (String) -> Void
    let onCheck: () -> Void
    let onMenu: () -> Void

    @State private var checks = 0

    var body: some View {
        let done = set.completedAt != nil
        let measure = exercise?.measure
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                checkDisc(done: done)
                if !["reps", "duration", "distance_duration"].contains(measure ?? "") {
                    let weight = set.weightKg ?? set.targetWeightKg
                    let shown = StrengthUI.weightText(
                        set.enteredUnit == "lb" ? weight.map { $0 / StrengthUI.kgPerLb } : weight
                    )
                    let value = shown.isEmpty ? "0" : shown
                    valueButton(field: "weight", value: value, label: "\(value) \(set.enteredUnit)")
                }
                if let measure, measure.hasSuffix("duration") {
                    let time = StrengthUI.clock(set.durationSeconds ?? 0)
                    valueButton(field: "duration", value: time, label: time)
                    if measure == "distance_duration" {
                        let metres = StrengthUI.weightText(set.distanceM)
                        let value = metres.isEmpty ? "0" : metres
                        valueButton(field: "distance", value: value, label: tr("strength_value_metres", value))
                            .fixedSize()
                    }
                } else {
                    let reps = String(set.reps ?? set.targetReps ?? 0)
                    valueButton(field: "reps", value: reps, label: tr("strength_reps_value", reps), effort: true)
                }
                Button(action: onMenu) {
                    Image(systemName: "ellipsis")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .foregroundStyle(Palette.text)
                .accessibilityLabel(tr("strength_set_menu"))
                .accessibilityIdentifier("strength-set-menu")
            }
            .frame(height: 56)
            if let note = set.note {
                CommentLine(text: note)
                    .padding(.leading, 60)
                    .padding(.bottom, 6)
            }
        }
    }

    private func checkDisc(done: Bool) -> some View {
        let outline = record ? Palette.medalGold : done ? Palette.success : Palette.borderStrong
        let fill = record ? Palette.medalGold.opacity(0.15) : done ? Palette.successSoft : Palette.surface
        return Button {
            checks += 1
            onCheck()
        } label: {
            ZStack {
                Circle().fill(fill)
                Circle().stroke(outline, lineWidth: 1)
                if record {
                    Text(tr("strength_pr_badge"))
                        .font(KondisFont.custom(14, .semibold))
                        .foregroundStyle(outline)
                } else if set.kind == "warmup" {
                    WarmupIcon(size: 26).foregroundStyle(Palette.text)
                } else {
                    Text(verbatim: label)
                        .font(KondisFont.custom(14, .semibold))
                        .foregroundStyle(Palette.text)
                }
            }
            .frame(width: 48, height: 48)
            // An open set that would be a record: the badge alone, the disc turns gold once it is done.
            .overlay(alignment: .topTrailing) {
                if pendingRecord {
                    Text(tr("strength_pr_badge"))
                        .font(KondisFont.custom(10, .bold))
                        .foregroundStyle(Palette.medalGold)
                        .padding(.horizontal, 4)
                        .background(RoundedRectangle(cornerRadius: 6).fill(Palette.surface))
                        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Palette.medalGold, lineWidth: 1))
                        .offset(x: 8, y: -6)
                }
            }
        }
        .buttonStyle(.borderless)
        .sensoryFeedback(.success, trigger: checks)
        .accessibilityLabel(set.kind == "warmup" ? tr("strength_kind_warmup") : label)
        .accessibilityHint(tr(done ? "strength_uncheck_set" : "strength_check_set"))
        .accessibilityAddTraits(done ? .isSelected : [])
        .accessibilityIdentifier("strength-check-set")
    }

    private func valueButton(field: String, value: String, label: String, effort: Bool = false) -> some View {
        Button { onEdit(field) } label: {
            SetValue(value: value, label: label, editing: editing == field)
                .overlay(alignment: .topTrailing) {
                    if effort { EffortMark(set: set, scale: effortScale).fixedSize().offset(y: -14) }
                }
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(label)
        .accessibilityIdentifier("strength-set-\(field)")
    }
}

/// "Max" or "Fail" over a set's reps, as StrengthLog marks a set taken to the limit or past it, and how hard
/// it was as lifters write it, "@8" or "2 RIR". An effort still to come, a target, shows muted.
private struct EffortMark: View {
    let set: StrengthSet
    let scale: String

    var body: some View {
        HStack(spacing: 4) {
            if set.failed {
                mark(tr("strength_fail"), Palette.danger)
            } else if set.maxReps {
                mark(tr("strength_max_badge"), Palette.accentText)
            }
            if let effort = StrengthUI.effortText(rpe: set.rpe, rir: set.rir) {
                mark(effort, Palette.text)
            } else if let target = set.targetRpe {
                mark(StrengthUI.targetEffortText(target, scale: scale), Palette.textMuted)
            }
        }
    }

    private func mark(_ text: String, _ color: Color) -> some View {
        Text(verbatim: text)
            .font(KondisFont.custom(12, .semibold))
            .foregroundStyle(color)
            .allowsHitTesting(false)
    }
}

/// A set's value as StrengthLog shows it: the number large, its unit small and muted. [label] is the localized
/// text that contains [value], such as "5 reps". The value open on the keypad is marked in its row, as
/// StrengthLog marks the number being typed.
struct SetValue: View {
    let value: String
    let label: String
    var editing: Bool = false

    var body: some View {
        Text(styled)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(
                RoundedRectangle(cornerRadius: Radius.control)
                    .fill(editing ? Palette.accentSoft : Color.clear)
            )
    }

    private var styled: AttributedString {
        var text = AttributedString(label)
        text.font = KondisFont.custom(13)
        text.foregroundColor = Palette.textMuted
        if let range = text.range(of: value) {
            text[range].font = KondisFont.custom(20, .semibold)
            text[range].foregroundColor = Palette.text
        }
        return text
    }
}
