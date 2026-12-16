import KondisCore
import SwiftUI

/// The page a workout ends on, after StrengthLog's: when it ran, its name and notes, what to do with sets still
/// open, and four check-in questions. A question left alone is saved as unanswered.
struct StrengthFinishView: View {
    let model: StrengthModel
    let onClose: () -> Void
    let onSave: (_ name: String, _ notes: String, _ checkIn: StrengthCheckIn, _ completeOpenSets: Bool) -> Void

    var body: some View {
        if let workout = model.snapshot.document?.workout {
            StrengthFinishForm(
                workout: workout,
                busy: model.busy,
                error: StrengthUI.error(model),
                onClose: onClose,
                onSave: onSave
            )
        } else {
            // Finished or discarded, here or elsewhere.
            Color.clear.onAppear(perform: onClose)
        }
    }
}

private struct StrengthFinishForm: View {
    let workout: StrengthWorkout
    let busy: Bool
    let error: ActionError?
    let onClose: () -> Void
    let onSave: (String, String, StrengthCheckIn, Bool) -> Void

    @State private var name: String
    @State private var notes: String
    @State private var feeling: Int?
    @State private var sleep: Int?
    @State private var calories: Int?
    @State private var stress: Int?
    @State private var completeOpen = true

    init(
        workout: StrengthWorkout,
        busy: Bool,
        error: ActionError?,
        onClose: @escaping () -> Void,
        onSave: @escaping (String, String, StrengthCheckIn, Bool) -> Void
    ) {
        self.workout = workout
        self.busy = busy
        self.error = error
        self.onClose = onClose
        self.onSave = onSave
        _name = State(initialValue: workout.name)
        _notes = State(initialValue: workout.notes ?? "")
    }

    var body: some View {
        let open = workout.blocks.flatMap(\.sets).filter { $0.completedAt == nil }.count
        NavigationStack {
            Form {
                if let error {
                    Section { ActionErrorText(error: error) }
                }
                Section {
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        VStack(spacing: 0) {
                            TimeLine(label: tr("strength_started"), value: formatDateTime(workout.startedAt))
                            Divider()
                            TimeLine(
                                label: tr("strength_finished"),
                                value: formatDateTime(KondisDate.string(from: context.date))
                            )
                            Divider()
                            TimeLine(
                                label: tr("strength_duration_label"),
                                value: StrengthUI.clock(StrengthUI.workoutSeconds(workout, now: context.date)),
                                strong: true
                            )
                        }
                    }
                }
                Section {
                    TextField(tr("strength_workout_name"), text: $name)
                        .onChange(of: name) { _, new in if new.count > 100 { name = String(new.prefix(100)) } }
                        .accessibilityIdentifier("strength-finish-name")
                } header: {
                    Text(tr("strength_workout_name"))
                }
                Section {
                    TextField(tr("strength_notes"), text: $notes, axis: .vertical)
                        .lineLimit(2 ... 6)
                        .onChange(of: notes) { _, new in if new.count > 4000 { notes = String(new.prefix(4000)) } }
                        .accessibilityIdentifier("strength-finish-notes")
                } header: {
                    Text(tr("strength_notes"))
                }
                if open > 0 {
                    Section {
                        StrengthChoice(
                            options: [true, false],
                            selected: completeOpen,
                            label: { tr($0 ? "strength_open_sets_done" : "strength_open_sets_remove") },
                            onSelect: { completeOpen = $0 }
                        )
                        .accessibilityIdentifier("strength-finish-open-sets")
                    } header: {
                        Text(tr("strength_open_sets", open))
                    }
                }
                Section {
                    CheckInQuestion(
                        question: tr("strength_feeling"),
                        value: $feeling,
                        labels: [tr("strength_scale_poor"), tr("strength_scale_normal"), tr("strength_scale_good")]
                    )
                    CheckInQuestion(
                        question: tr("strength_checkin_sleep"),
                        value: $sleep,
                        labels: [tr("strength_scale_poor"), tr("strength_scale_normal"), tr("strength_scale_good")]
                    )
                    CheckInQuestion(
                        question: tr("strength_checkin_calories"),
                        value: $calories,
                        labels: [
                            tr("strength_scale_deficit"), tr("strength_scale_balance"), tr("strength_scale_surplus"),
                        ]
                    )
                    CheckInQuestion(
                        question: tr("strength_checkin_stress"),
                        value: $stress,
                        labels: [tr("strength_scale_stressful"), "", tr("strength_scale_relaxed")]
                    )
                }
            }
            .scrollContentBackground(.hidden)
            .background(Palette.page.ignoresSafeArea())
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(tr("strength_finish_title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(action: onClose) { Image(systemName: "chevron.backward") }
                        .accessibilityLabel(tr("strength_keep_logging"))
                        .accessibilityIdentifier("strength-keep-logging")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("strength_save_workout")) {
                        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
                        onSave(
                            trimmed.isEmpty ? workout.name : trimmed,
                            notes,
                            StrengthCheckIn(feeling: feeling, sleep: sleep, calories: calories, stress: stress),
                            completeOpen
                        )
                    }
                    .fontWeight(.semibold)
                    .disabled(busy)
                    .accessibilityIdentifier("strength-save-workout")
                }
            }
        }
        .interactiveDismissDisabled(busy)
    }
}

private struct TimeLine: View {
    let label: String
    let value: String
    var strong = false

    var body: some View {
        HStack {
            Text(verbatim: label).foregroundStyle(Palette.textMuted)
            Spacer()
            Text(verbatim: value)
                .font(strong ? KondisFont.titleMedium : KondisFont.bodyMedium)
                .monospacedDigit()
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
}

/// A question answered on five stops. Until it is touched it sits quiet in the middle and counts as
/// unanswered; [labels] name the two ends and the middle.
private struct CheckInQuestion: View {
    let question: String
    @Binding var value: Int?
    let labels: [String]

    var body: some View {
        let answered = value != nil
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(verbatim: question)
                    .font(KondisFont.custom(14, .medium))
                    .frame(maxWidth: .infinity, alignment: .leading)
                if answered {
                    Button(tr("strength_checkin_clear")) { value = nil }
                        .buttonStyle(.borderless)
                        .foregroundStyle(Palette.accentText)
                }
            }
            Slider(
                value: Binding(get: { Double(value ?? 3) }, set: { value = min(max(Int($0.rounded()), 1), 5) }),
                in: 1 ... 5,
                step: 1
            )
            .tint(answered ? Palette.accent : Palette.border)
            .accessibilityLabel(question)
            .accessibilityValue(answered ? String(value ?? 3) : tr("strength_checkin_unanswered"))
            HStack {
                ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
                    Text(verbatim: label)
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                        .frame(
                            maxWidth: .infinity,
                            alignment: index == 0 ? .leading : index == labels.count - 1 ? .trailing : .center
                        )
                }
            }
        }
        .padding(.vertical, 6)
    }
}
