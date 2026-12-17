import KondisCore
import SwiftUI
import UIKit

/// The Train tab: the active strength workout when one is open, else the way into one.
struct TrainView: View {
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator
    @State private var model = StrengthModel()
    /// Whether the active workout is open rather than the Train home, kept across launches as the Android
    /// screen keeps it across process death.
    @SceneStorage("train-show-workout") private var showWorkout = false

    var body: some View {
        let snapshot = model.snapshot
        Group {
            if showWorkout, let document = snapshot.document {
                ActiveStrengthView(
                    model: model,
                    document: document,
                    catalog: snapshot.catalog,
                    units: app.units,
                    onActivity: { id in
                        showWorkout = false
                        navigator.push(.activity(id: id))
                    }
                )
            } else {
                TrainHome(snapshot: snapshot, busy: model.busy, error: StrengthUI.error(model)) { routineId, repeatId in
                    if snapshot.document == nil {
                        StrengthUI.start(model, routineId: routineId, repeatId: repeatId)
                    }
                    showWorkout = true
                }
            }
        }
        .background(Palette.page.ignoresSafeArea())
        .task { await StrengthUI.attach(model) }
        // A start that failed leaves nothing to show; back to the home, where its error shows.
        .onChange(of: model.busy) { _, busy in
            if !busy, StrengthUI.error(model)?.key == "strength_start_failed" { showWorkout = false }
        }
    }
}

/// The Train tab without a workout open. [onStart] opens the workout, starting one first if none is active.
struct TrainHome: View {
    let snapshot: StrengthSnapshot
    let busy: Bool
    let error: ActionError?
    let onStart: (_ routineId: String?, _ repeatId: String?) -> Void

    var body: some View {
        let document = snapshot.document
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Button { onStart(nil, nil) } label: {
                    if let document {
                        Text(verbatim: "\(tr("strength_resume_clock")) · \(document.workout.name)")
                            .lineLimit(1)
                    } else {
                        Text(tr("strength_start_empty"))
                    }
                }
                .buttonStyle(.kondis)
                .disabled(busy)
                .accessibilityIdentifier("strength-start")

                if document == nil, let recent = snapshot.catalog.history.first {
                    Button { onStart(nil, recent.id) } label: {
                        Text(tr("strength_repeat_last", recent.name))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.strengthText)
                    .disabled(busy)
                    .accessibilityIdentifier("strength-repeat-last")
                }

                if let error { ActionErrorText(error: error) }

                if !snapshot.catalog.routines.isEmpty {
                    Text(tr("strength_routines"))
                        .font(KondisFont.titleLarge)
                        .padding(.top, 8)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(snapshot.catalog.routines, id: \.id) { routine in
                        Button { onStart(routine.id, nil) } label: { Text(verbatim: routine.name) }
                            .buttonStyle(.kondisSecondary)
                            .disabled(busy || document != nil)
                    }
                }
            }
            .padding(16)
        }
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(tr("strength_train"))
    }
}

/// A set's value open on the keypad, or a set open in the plate calculator.
struct SetTarget: Identifiable, Equatable {
    var block: StrengthBlock
    var set: StrengthSet
    var field: String

    var id: String { "\(set.id):\(field)" }
}

/// A set whose options sheet is open, by id, so the sheet always shows the set as it is now.
private struct SetMenu: Identifiable, Hashable {
    let blockId: String
    let setId: String

    var id: String { setId }
}

private struct ExerciseMenu: Identifiable, Hashable {
    let blockId: String

    var id: String { blockId }
}

/// The workout being logged: a card per exercise with its sets, the rest timer, and the keypad docked under
/// the list while a value is typed.
struct ActiveStrengthView: View {
    let model: StrengthModel
    let document: StrengthDocument
    let catalog: StrengthCatalog
    let units: UnitSystem
    let onActivity: (String) -> Void

    @State private var picker = false
    @State private var finish = false
    @State private var discard = false
    @State private var restSettings = false
    @State private var target: SetTarget?
    // The keypad's unsaved value, kept when another value is tapped while it is open, as a text field keeps
    // what was typed when focus moves on.
    @State private var draft: StrengthSet?
    @State private var plates: SetTarget?
    @State private var pendingPlates: SetTarget?
    @State private var setMenu: SetMenu?
    @State private var exerciseMenu: ExerciseMenu?

    private var workout: StrengthWorkout { document.workout }
    private var preferences: StrengthPreferences { document.context.preferences }

    var body: some View {
        content
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .safeAreaInset(edge: .bottom, spacing: 0) { bottomPanel }
            .sheet(isPresented: $picker) {
                StrengthPicker(exercises: catalog.exercises, onClose: { picker = false }) { exercise, copy in
                    picker = false
                    StrengthUI.addExercise(model, id: exercise.id, copy: copy)
                }
            }
            .sheet(isPresented: $finish) {
                StrengthFinishView(model: model, onClose: { finish = false }) { name, notes, checkIn, complete in
                    StrengthUI.finish(model, name: name, notes: notes, checkIn: checkIn, complete: complete) { id in
                        finish = false
                        onActivity(id)
                    }
                }
            }
            .sheet(isPresented: $restSettings) {
                let remaining = StrengthRestClock.remaining(restEndsAt: workout.restEndsAt, now: .now)
                RestTimeSheet(
                    initial: remaining > 0 ? remaining : preferences.defaultRestSeconds,
                    onClose: { restSettings = false },
                    onSet: { StrengthUI.rest(model, $0) }
                )
            }
            // The calculator opens once the options sheet is gone; one sheet cannot open while another closes.
            .sheet(item: $setMenu, onDismiss: {
                plates = pendingPlates
                pendingPlates = nil
            }) { menu in
                SetOptionsHost(model: model, menu: menu, onPlates: { block, set in
                    pendingPlates = SetTarget(block: block, set: set, field: "weight")
                    setMenu = nil
                }, onClose: { setMenu = nil })
            }
            .sheet(item: $exerciseMenu) { menu in
                ExerciseOptionsHost(model: model, blockId: menu.blockId, onClose: { exerciseMenu = nil })
            }
            .sheet(item: $plates) { current in
                PlateCalculatorView(
                    set: current.set,
                    exerciseBarKg: exercise(current.block)?.preference?.barKg,
                    model: model,
                    onClose: { plates = nil }
                ) { set in
                    plates = nil
                    StrengthUI.edit(model, current.block, set)
                }
            }
            .confirmationDialog(tr("strength_discard"), isPresented: $discard, titleVisibility: .visible) {
                Button(tr("strength_discard"), role: .destructive) { StrengthUI.discard(model) }
                Button(tr("close"), role: .cancel) {}
            } message: {
                Text(tr("strength_discard_confirm"))
            }
            .onChange(of: target) { _, current in if current == nil { draft = nil } }
            // The phone stays awake through the workout, as the lifter asked in their preferences.
            .onAppear { UIApplication.shared.isIdleTimerDisabled = preferences.keepScreenOn }
            .onChange(of: preferences.keepScreenOn) { _, on in UIApplication.shared.isIdleTimerDisabled = on }
            .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
            // Where the workout is done, from one fix; again after a relaunch when it is still missing.
            .task(id: workout.id) { await StrengthUI.locate(model, workoutId: workout.id) }
    }

    @ViewBuilder
    private var content: some View {
        if let pausedAt = workout.pausedAt {
            VStack(spacing: 12) {
                if let error = StrengthUI.error(model) { ActionErrorText(error: error).padding(.horizontal, 16) }
                Spacer()
                Text(tr("strength_paused")).font(KondisFont.headlineMedium)
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let since = KondisDate.parse(pausedAt).map { context.date.timeIntervalSince($0) } ?? 0
                    Text(verbatim: StrengthUI.clock(Int(since)))
                        .font(KondisFont.titleLarge)
                        .monospacedDigit()
                }
                Button(tr("strength_resume_clock")) { StrengthUI.pause(model, false) }
                    .buttonStyle(.kondis)
                    .fixedSize()
                    .accessibilityIdentifier("strength-resume")
                Spacer()
            }
            .frame(maxWidth: .infinity)
            .background(Palette.page.ignoresSafeArea())
        } else {
            workoutList
        }
    }

    private var workoutList: some View {
        let records = StrengthUI.records(document)
        return ScrollViewReader { proxy in
            List {
                if let error = StrengthUI.error(model) {
                    ActionErrorText(error: error)
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
                ForEach(Array(workout.blocks.enumerated()), id: \.element.id) { _, block in
                    StrengthExerciseSection(
                        block: block,
                        exercise: exercise(block),
                        records: records,
                        editing: editing(block),
                        onEdit: { set, field in edit(block, set, field) },
                        onCheck: { set in
                            if let missing = StrengthUI.toggle(model, block, set) { edit(block, set, missing) }
                        },
                        onSetMenu: { set in setMenu = SetMenu(blockId: block.id, setId: set.id) },
                        onExerciseMenu: { exerciseMenu = ExerciseMenu(blockId: block.id) },
                        onAddSet: { kind in StrengthUI.addSet(model, block, kind: kind) },
                        onDeleteSet: { set in StrengthUI.removeSet(model, set.id) }
                    )
                }
                Section {
                    Button { picker = true } label: {
                        Label(tr("strength_add_exercise"), systemImage: "plus")
                    }
                    .buttonStyle(.kondisSecondary)
                    .disabled(model.busy)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
                    .accessibilityIdentifier("strength-add-exercise")
                    totals
                }
            }
            .listStyle(.insetGrouped)
            .listSectionSpacing(10)
            .scrollContentBackground(.hidden)
            .background(Palette.page.ignoresSafeArea())
            .scrollDismissesKeyboard(.never)
            // The keypad takes the bottom of the screen, so the row being edited scrolls up to sit just above
            // it (and above the rest bar), as StrengthLog keeps the line you type into in view.
            .onChange(of: target?.id) { _, id in
                guard id != nil, let setId = target?.set.id else { return }
                Task {
                    try? await Task.sleep(for: .milliseconds(350))
                    withAnimation { proxy.scrollTo(setId, anchor: .bottom) }
                }
            }
        }
    }

    @ViewBuilder
    private var totals: some View {
        // Every set checked off counts, warm-ups and failed sets too, as the finished workout will.
        let sets = workout.blocks.flatMap(\.sets).filter { $0.completedAt != nil }
        if !sets.isEmpty {
            let volume = sets.reduce(0.0) { $0 + ($1.weightKg ?? 0) * Double($1.reps ?? 0) }
            // A workout in one unit totals in it; mixed units total in the lifter's own.
            let unit = StrengthUI.sharedUnit(sets.filter { $0.weightKg != nil }.map(\.enteredUnit)) ?? units.weightUnit
            Text(
                verbatim: "\(tr("strength_sets_count", sets.count)) · \(tr("strength_volume")) "
                    + StrengthUI.weightIn(volume, unit)
            )
            .font(KondisFont.bodyMedium)
            .foregroundStyle(Palette.textMuted)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .accessibilityIdentifier("strength-totals")
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button { discard = true } label: { Image(systemName: "xmark") }
                .accessibilityLabel(tr("strength_discard"))
                .accessibilityIdentifier("strength-discard")
        }
        ToolbarItem(placement: .principal) {
            VStack(spacing: 0) {
                Text(verbatim: workout.name)
                    .font(KondisFont.titleSmall)
                    .lineLimit(1)
                TimelineView(.periodic(from: .now, by: 0.5)) { context in
                    Text(verbatim: StrengthUI.clock(StrengthUI.workoutSeconds(workout, now: context.date)))
                        .font(KondisFont.titleMedium)
                        .monospacedDigit()
                }
            }
            .accessibilityElement(children: .combine)
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button { StrengthUI.restTimer(model, !preferences.restTimer) } label: {
                Image(systemName: "timer")
                    .foregroundStyle(preferences.restTimer ? Palette.accentText : Palette.textMuted)
            }
            .accessibilityLabel(tr("strength_rest_timer"))
            .accessibilityAddTraits(preferences.restTimer ? .isSelected : [])
            .accessibilityIdentifier("strength-rest-timer")
            Button { StrengthUI.pause(model, workout.pausedAt == nil) } label: {
                Image(systemName: workout.pausedAt == nil ? "pause" : "play")
            }
            .accessibilityLabel(tr(workout.pausedAt == nil ? "strength_pause" : "strength_resume_clock"))
            .accessibilityIdentifier("strength-pause")
            Button { finish = true } label: {
                Image(systemName: "checkmark").fontWeight(.semibold)
            }
            .disabled(model.busy)
            .accessibilityLabel(tr("strength_finish"))
            .accessibilityIdentifier("strength-finish")
        }
    }

    /// The rest bar, while the timer is on or a rest runs, and the keypad under it while a value is typed.
    private var bottomPanel: some View {
        VStack(spacing: 0) {
            if workout.pausedAt == nil {
                TimelineView(.periodic(from: .now, by: 0.25)) { context in
                    restBar(now: context.date)
                }
            }
            if let current = target {
                StrengthKeypad(
                    set: current.set,
                    field: current.field,
                    preferences: preferences,
                    exercise: exercise(current.block),
                    onPlates: { calculation in
                        target = nil
                        plates = SetTarget(block: current.block, set: calculation, field: "weight")
                    },
                    onDraft: { draft = $0 },
                    onClose: { target = nil }
                ) { changed in
                    target = nil
                    StrengthUI.edit(model, current.block, changed)
                }
                .id(current.id)
            }
        }
    }

    @ViewBuilder
    private func restBar(now: Date) -> some View {
        let remaining = StrengthRestClock.remaining(restEndsAt: workout.restEndsAt, now: now)
        let duration = StrengthRestClock.duration(restStartedAt: workout.restStartedAt, restEndsAt: workout.restEndsAt)
        // The rest timer is opt in: its bar shows when the timer is on, or while a rest set elsewhere runs.
        if preferences.restTimer || remaining > 0 {
            HStack(spacing: 0) {
                Button(tr("strength_rest_restart")) { StrengthUI.rest(model, preferences.defaultRestSeconds) }
                    .buttonStyle(.strengthText)
                Button { restSettings = true } label: {
                    VStack(spacing: 2) {
                        Text(verbatim: StrengthUI.clock(remaining > 0 ? remaining : preferences.defaultRestSeconds))
                            .font(KondisFont.titleLarge)
                            .monospacedDigit()
                            .foregroundStyle(Palette.text)
                        if remaining > 0, duration > 0 {
                            ProgressView(value: StrengthRestClock.progress(remaining: remaining, duration: duration))
                                .tint(Palette.accent)
                        }
                    }
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tr("strength_rest_edit"))
                .accessibilityValue(StrengthUI.clock(remaining > 0 ? remaining : preferences.defaultRestSeconds))
                .accessibilityIdentifier("strength-rest-clock")
                let restAgain = remaining > 0 ? 0 : preferences.defaultRestSeconds
                Button(tr(remaining > 0 ? "strength_rest_stop" : "strength_rest_start")) {
                    StrengthUI.rest(model, restAgain)
                }
                .buttonStyle(.strengthText)
                .accessibilityIdentifier("strength-rest-toggle")
            }
            .padding(.horizontal, 6)
            .background(Capsule().fill(Palette.raised))
            .overlay(Capsule().stroke(Palette.borderStrong, lineWidth: 1))
            .padding(12)
        }
    }

    /// The value of [block] open on the keypad, if any.
    private func editing(_ block: StrengthBlock) -> (setId: String, field: String)? {
        guard let target, target.block.id == block.id else { return nil }
        return (target.set.id, target.field)
    }

    private func exercise(_ block: StrengthBlock) -> StrengthExercise? {
        document.context.exercises.first { $0.id == block.exerciseId }
    }

    /// Opens [field] of [set] on the keypad, first saving what was typed into the value open before it.
    private func edit(_ block: StrengthBlock, _ set: StrengthSet, _ field: String) {
        if let open = target, let typed = draft { StrengthUI.edit(model, open.block, typed) }
        draft = nil
        target = SetTarget(block: block, set: set, field: field)
    }
}

/// The set options sheet for the set as it is now; it closes when the set is gone.
private struct SetOptionsHost: View {
    let model: StrengthModel
    let menu: SetMenu
    let onPlates: (StrengthBlock, StrengthSet) -> Void
    let onClose: () -> Void

    var body: some View {
        let document = model.snapshot.document
        let block = document?.workout.blocks.first { $0.id == menu.blockId }
        if let document, let block, let set = block.sets.first(where: { $0.id == menu.setId }) {
            let exercise = document.context.exercises.first { $0.id == block.exerciseId }
            let index = block.sets.firstIndex { $0.id == set.id } ?? 0
            SetOptionsSheet(
                exerciseName: exercise?.name ?? "",
                title: title(block, set),
                set: set,
                stats: StrengthUI.liftStats(document, block, set),
                openScale: StrengthUI.loggedScale(set, block, exercise),
                showPlates: exercise?.equipment == "barbell",
                canMoveUp: index > 0,
                canMoveDown: index < block.sets.count - 1,
                onChange: { StrengthUI.edit(model, block, $0) },
                onPlates: { onPlates(block, set) },
                onMove: { up in StrengthUI.moveSet(model, block, set, up: up) },
                onDelete: {
                    onClose()
                    StrengthUI.removeSet(model, set.id)
                },
                onClose: onClose
            )
        } else {
            Color.clear.onAppear(perform: onClose)
        }
    }

    /// The set's kind and number, then its values as typed: "Set 2 · 100 kg × 5 reps".
    private func title(_ block: StrengthBlock, _ set: StrengthSet) -> String {
        let working = block.sets.filter { $0.kind == "working" }
        let kind: String
        switch set.kind {
        case "warmup": kind = tr("strength_kind_warmup")
        case "drop": kind = tr("strength_kind_drop")
        default: kind = tr("strength_set_number", (working.firstIndex { $0.id == set.id } ?? 0) + 1)
        }
        var values: [String] = []
        if let kg = set.weightKg {
            let shown = set.enteredUnit == "lb" ? kg / StrengthUI.kgPerLb : kg
            values.append("\(StrengthUI.weightText(shown)) \(set.enteredUnit)")
        }
        if let reps = set.reps { values.append(tr("strength_reps_value", String(reps))) }
        return [kind, values.joined(separator: " × ")]
            .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            .joined(separator: " · ")
    }
}

/// The exercise options sheet for the exercise as it is now; it closes when the exercise is gone.
private struct ExerciseOptionsHost: View {
    let model: StrengthModel
    let blockId: String
    let onClose: () -> Void

    var body: some View {
        let document = model.snapshot.document
        let blocks = document?.workout.blocks ?? []
        if let document, let index = blocks.firstIndex(where: { $0.id == blockId }) {
            let block = blocks[index]
            let exercise = document.context.exercises.first { $0.id == block.exerciseId }
            let warmups = StrengthUI.warmupPlan(document, block)
            ExerciseOptionsSheet(
                exerciseName: exercise?.name ?? "",
                block: block,
                warmupLabel: warmups.map { tr("strength_warmups_to", StrengthUI.weightWith($0.working, $0.unit)) },
                onWarmUp: {
                    onClose()
                    StrengthUI.warmUp(model, block)
                },
                defaultRestSeconds: exercise?.preference?.restSeconds ?? document.context.preferences.defaultRestSeconds,
                canMoveUp: index > 0,
                canMoveDown: index < blocks.count - 1,
                onChange: { StrengthUI.editExercise(model, $0) },
                onMove: { up in StrengthUI.moveExercise(model, block, up: up) },
                onRemove: {
                    onClose()
                    StrengthUI.removeExercise(model, block.id)
                },
                onClose: onClose
            )
        } else {
            Color.clear.onAppear(perform: onClose)
        }
    }
}
