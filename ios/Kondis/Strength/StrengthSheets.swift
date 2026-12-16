import KondisCore
import SwiftUI

/// Picks an exercise to add. Like StrengthLog, the picker opens on the exercises you log most; a search looks
/// through all of them.
struct StrengthPicker: View {
    let exercises: [StrengthExercise]
    let onClose: () -> Void
    let onPick: (StrengthExercise, Bool) -> Void

    @State private var query = ""
    @State private var copy = true
    @State private var all = false

    var body: some View {
        let live = exercises.filter { !$0.archived }
        let mostUsed = live.filter { $0.useCount > 0 }.sorted { a, b in
            a.useCount != b.useCount ? a.useCount > b.useCount : a.name < b.name
        }
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        let searching = !trimmed.isEmpty
        let visible = searching
            ? live.filter { $0.name.localizedCaseInsensitiveContains(trimmed) }
            : (all || mostUsed.isEmpty ? live : mostUsed)
        NavigationStack {
            List {
                Section {
                    if !mostUsed.isEmpty, !searching {
                        StrengthChoice(
                            options: [false, true],
                            selected: all,
                            label: { tr($0 ? "strength_all_exercises" : "strength_most_used") },
                            onSelect: { all = $0 }
                        )
                        .accessibilityIdentifier("strength-picker-scope")
                    }
                    Toggle(tr("strength_copy_previous"), isOn: $copy)
                        .tint(Palette.accent)
                        .accessibilityIdentifier("strength-copy-previous")
                }
                Section {
                    ForEach(visible, id: \.id) { exercise in
                        Button { onPick(exercise, copy) } label: {
                            Text(verbatim: exercise.name)
                                .foregroundStyle(Palette.text)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                    }
                    if visible.isEmpty {
                        Text(tr("strength_no_exercises", query))
                            .foregroundStyle(Palette.textMuted)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Palette.page.ignoresSafeArea())
            .searchable(
                text: $query,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: Text(tr("strength_search_exercises"))
            )
            .navigationTitle(tr("strength_add_exercise"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("close"), action: onClose)
                }
            }
        }
        .presentationDetents([.large])
        .accessibilityIdentifier("strength-picker")
    }
}

/// Sets how long the rest that runs, or the next one, lasts, in steps of 30 seconds up to an hour.
struct RestTimeSheet: View {
    let initial: Int
    let onClose: () -> Void
    let onSet: (Int) -> Void

    @State private var seconds: Int

    init(initial: Int, onClose: @escaping () -> Void, onSet: @escaping (Int) -> Void) {
        self.initial = initial
        self.onClose = onClose
        self.onSet = onSet
        _seconds = State(initialValue: initial)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(tr("strength_rest_edit"))
                .font(KondisFont.titleLarge)
            HStack {
                Button(tr("strength_rest_less")) { seconds = max(seconds - 30, 0) }
                    .buttonStyle(.strengthText)
                    .accessibilityIdentifier("strength-rest-less")
                Spacer()
                Text(verbatim: StrengthUI.clock(seconds))
                    .font(KondisFont.displaySmall)
                    .monospacedDigit()
                    .accessibilityIdentifier("strength-rest-seconds")
                Spacer()
                Button(tr("strength_rest_more")) { seconds = min(seconds + 30, 3600) }
                    .buttonStyle(.strengthText)
                    .accessibilityIdentifier("strength-rest-more")
            }
            Button(tr("done")) {
                onSet(seconds)
                onClose()
            }
            .buttonStyle(.kondis)
            .accessibilityIdentifier("strength-rest-done")
        }
        .padding(16)
        .presentationDetents([.height(220)])
        .presentationBackground(Palette.raised)
    }
}
