import KondisCore
import SwiftUI
import UIKit

/// The value of one set being typed, docked under the workout as StrengthLog's keypad: no scrim, so the list
/// above stays live and scrolls. One line holds the plates, the value, the unit and Done; the system number
/// pad types. The value being typed is also marked in its row, so the keypad needs no title. Closing it
/// keeps the set as it was.
struct StrengthKeypad: View {
    let set: StrengthSet
    let field: String
    let preferences: StrengthPreferences
    let exercise: StrengthExercise?
    let onPlates: (StrengthSet) -> Void
    var onDraft: (StrengthSet?) -> Void = { _ in }
    let onClose: () -> Void
    let onSave: (StrengthSet) -> Void

    @State private var unit: String
    @State private var value: String
    private let initial: String
    @FocusState private var focused: Bool

    init(
        set: StrengthSet,
        field: String,
        preferences: StrengthPreferences,
        exercise: StrengthExercise?,
        onPlates: @escaping (StrengthSet) -> Void,
        onDraft: @escaping (StrengthSet?) -> Void = { _ in },
        onClose: @escaping () -> Void,
        onSave: @escaping (StrengthSet) -> Void
    ) {
        self.set = set
        self.field = field
        self.preferences = preferences
        self.exercise = exercise
        self.onPlates = onPlates
        self.onDraft = onDraft
        self.onClose = onClose
        self.onSave = onSave
        let starting: Double? = switch field {
        case "weight": (set.weightKg ?? set.targetWeightKg).map { set.enteredUnit == "lb" ? $0 / StrengthUI.kgPerLb : $0 }
        case "reps": (set.reps ?? set.targetReps).map { Double($0) }
        case "duration": set.durationSeconds.map { Double($0) }
        default: set.distanceM
        }
        let text = StrengthUI.weightText(starting)
        initial = text
        _value = State(initialValue: text)
        _unit = State(initialValue: set.enteredUnit)
    }

    private var allowsDecimal: Bool { field == "weight" || field == "distance" }
    private var canShowBar: Bool { exercise?.equipment == "barbell" && field == "weight" }

    /// The typed weight in kilos, within what a set can hold.
    private var kg: Double? {
        StrengthEntry.number(value).map { min(max(unit == "lb" ? $0 * StrengthUI.kgPerLb : $0, 0), 2000) }
    }

    private func changed() -> StrengthSet {
        var changed = set
        switch field {
        case "weight":
            changed.weightKg = kg
            changed.enteredUnit = unit
        case "reps":
            changed.reps = Int(value).map { min(max($0, 0), 1000) }
        case "duration":
            changed.durationSeconds = Int(value)
        default:
            changed.distanceM = StrengthEntry.number(value)
        }
        return changed
    }

    var body: some View {
        HStack(spacing: 6) {
            Button(action: onClose) {
                Image(systemName: "keyboard.chevron.compact.down")
                    .frame(width: 36, height: 44)
                    .contentShape(Rectangle())
            }
            .foregroundStyle(Palette.textMuted)
            .accessibilityLabel(tr("close"))
            .accessibilityIdentifier("strength-keypad-close")
            if canShowBar, let exercise {
                Button {
                    var calculation = set
                    calculation.weightKg = kg
                    calculation.enteredUnit = unit
                    onPlates(calculation)
                } label: {
                    // A set loads from the active gym of its unit, so one typed in pounds gets a US gym's bar
                    // and plates.
                    let kit = StrengthUI.plateKit(
                        unit: unit, exerciseBarKg: exercise.preference?.barKg, preferences: preferences
                    )
                    PlateStack(load: StrengthUI.load(kit, weightKg: kg), kit: kit)
                        .frame(maxWidth: .infinity)
                        .frame(height: 38)
                }
                .accessibilityLabel(tr("strength_plate_calculator"))
                .accessibilityIdentifier("strength-keypad-plates")
            }
            TextField(text: $value, prompt: Text(verbatim: "0")) { Text(tr("strength_\(field)")) }
                .keyboardType(allowsDecimal ? .decimalPad : .numberPad)
                .focused($focused)
                .font(KondisFont.headlineLarge)
                .monospacedDigit()
                .multilineTextAlignment(.center)
                .frame(minWidth: 64, maxWidth: 120)
                .padding(.horizontal, 6)
                .background(RoundedRectangle(cornerRadius: Radius.control).fill(Palette.surfaceMuted))
                .accessibilityIdentifier("strength-keypad-value")
            if field == "weight" {
                Button(tr("strength_unit_switch", unit)) {
                    let typed = kg
                    unit = unit == "kg" ? "lb" : "kg"
                    value = StrengthUI.weightText(typed.map { unit == "lb" ? $0 / StrengthUI.kgPerLb : $0 })
                }
                .buttonStyle(.strengthText)
                .fixedSize()
                .accessibilityIdentifier("strength-keypad-unit")
            }
            if !canShowBar { Spacer(minLength: 0) }
            Button(tr("done")) { onSave(changed()) }
                .buttonStyle(.kondis)
                .fixedSize()
                .accessibilityIdentifier("strength-keypad-done")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            UnevenRoundedRectangle(topLeadingRadius: 20, topTrailingRadius: 20).fill(Palette.raised)
        )
        .overlay(
            UnevenRoundedRectangle(topLeadingRadius: 20, topTrailingRadius: 20).stroke(Palette.border, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("strength_\(field)"))
        .task { focused = true }
        // Until a key is pressed the value is selected, as a text field selects all on focus, so typing
        // replaces it.
        .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidBeginEditingNotification)) { note in
            (note.object as? UITextField)?.perform(
                #selector(UIResponderStandardEditActions.selectAll(_:)), with: nil, afterDelay: 0
            )
        }
        .onChange(of: value) { old, new in
            guard let clean = StrengthEntry.sanitize(new, allowsDecimal: allowsDecimal) else {
                value = old
                return
            }
            if clean != new { value = clean } else { updateDraft() }
        }
        .onChange(of: unit) { updateDraft() }
    }

    /// What a tap on another value saves: anything typed, nothing while the old value is untouched.
    private func updateDraft() {
        onDraft(value == initial && unit == set.enteredUnit ? nil : changed())
    }
}
