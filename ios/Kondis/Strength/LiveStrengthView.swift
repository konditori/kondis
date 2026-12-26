import KondisCore
import Observation
import SwiftUI

/// A workout someone is lifting right now, on the feed: its name, who and how long, the last set, a dot for
/// each set (gold for a record, filled when done), and how many of the planned sets are done. Without
/// [onClick] the card opens the live workout itself.
struct LiveStrengthCard: View {
    let activity: StrengthLiveActivity
    let progress: StrengthLiveProgress
    var onClick: (() -> Void)?

    init(activity: StrengthLiveActivity, progress: StrengthLiveProgress, onClick: (() -> Void)? = nil) {
        self.activity = activity
        self.progress = progress
        self.onClick = onClick
    }

    var body: some View {
        if let onClick {
            Button(action: onClick) { card }.buttonStyle(.plain)
        } else {
            NavigationLink(value: Route.liveStrength(workoutId: progress.workoutId)) { card }.buttonStyle(.plain)
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: progress.workoutName)
                        .font(KondisFont.titleLarge)
                        .foregroundStyle(Palette.text)
                    let status = tr(activity.status == "paused" ? "paused" : "strength_lifting_now")
                    Text(verbatim: [activity.athlete?.name, status].compactMap { $0 }.joined(separator: " · "))
                        .foregroundStyle(Palette.textMuted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(verbatim: StrengthUI.clock(elapsed(context.date)))
                        .font(KondisFont.custom(14, .semibold))
                        .monospacedDigit()
                        .foregroundStyle(Palette.text)
                }
            }
            if let set = progress.lastSet {
                let load = set.weightKg.map { StrengthUI.weightIn($0, set.enteredUnit) }
                let reps = set.reps.map { load == nil ? "\($0) \(tr("strength_reps_unit"))" : "× \($0)" }
                Text(verbatim: [set.exerciseName, load, reps].compactMap { $0 }.joined(separator: " "))
                    .font(KondisFont.custom(14, .medium))
                    .foregroundStyle(Palette.text)
            }
            StrengthFlowLayout(horizontalSpacing: 9, verticalSpacing: 4) {
                ForEach(Array(progress.exercises.enumerated()), id: \.offset) { _, exercise in
                    HStack(spacing: 3) {
                        ForEach(Array(exercise.marks.enumerated()), id: \.offset) { _, mark in
                            let color = mark == "record" ? Palette.medalGold
                                : mark == "done" ? Palette.textMuted : Palette.borderStrong
                            Circle()
                                .fill(mark == "open" ? Color.clear : color)
                                .overlay(Circle().stroke(color, lineWidth: 1))
                                .frame(width: 9, height: 9)
                        }
                    }
                }
            }
            .accessibilityHidden(true)
            Text(tr("strength_set_progress", progress.setsDone, progress.setsPlanned))
                .font(KondisFont.bodySmall)
                .foregroundStyle(Palette.textMuted)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .kondisPanelBackground()
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("live-strength-card")
    }

    private func elapsed(_ now: Date) -> Int {
        guard let start = KondisDate.parse(activity.startedAt) else { return 0 }
        let end = progress.pausedAt.flatMap(KondisDate.parse) ?? now
        return Int(floor(end.timeIntervalSince(start))) - progress.pausedSeconds
    }
}

/// Someone's workout as they lift it: refreshed whenever the server says it moved on, and once on each
/// reconnect to catch up.
@Observable
final class LiveStrengthModel {
    private(set) var workout: StrengthLiveView?
    private(set) var unavailable = false

    func watch(id: String) async {
        await refresh(id)
        for await event in ActivityEventClient.shared.observeStrength() {
            if event.isConnected || (event.type == "live-strength.updated" && event.activityId == id) {
                await refresh(id)
            }
        }
    }

    private func refresh(_ id: String) async {
        do {
            workout = try await StrengthUI.liveWorkout(id: id)
            unavailable = false
        } catch {
            // A workout that ended is gone from the live view; anything else is a connection that comes back.
            unavailable = isHTTPStatus(error, [404])
            if !unavailable { logFailure("Could not refresh the live workout", error) }
        }
    }
}

struct LiveStrengthView: View {
    let id: String

    @State private var model = LiveStrengthModel()

    var body: some View {
        List {
            if model.unavailable {
                Text(tr("strength_workout_unavailable"))
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("live-strength-unavailable")
            } else if let workout = model.workout {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: workout.name).font(KondisFont.headlineSmall)
                        Text(verbatim: workout.athlete.name).foregroundStyle(Palette.textMuted)
                        if let activityId = workout.activityId {
                            NavigationLink(value: Route.activity(id: activityId)) {
                                Text(tr("strength_view_activity")).foregroundStyle(Palette.accentText)
                            }
                            .accessibilityIdentifier("live-strength-activity")
                        }
                    }
                    .listRowBackground(Color.clear)
                }
                ForEach(Array(workout.blocks.enumerated()), id: \.offset) { _, block in
                    Section {
                        ForEach(Array(block.sets.enumerated()), id: \.offset) { _, set in
                            LiveSetRow(set: set)
                        }
                    } header: {
                        Text(verbatim: block.exerciseName)
                            .font(KondisFont.titleLarge)
                            .foregroundStyle(Palette.text)
                            .textCase(nil)
                    }
                    .listRowBackground(Palette.surface)
                }
                if workout.blocks.isEmpty {
                    Text(tr("strength_no_logged_sets"))
                        .foregroundStyle(Palette.textMuted)
                        .listRowBackground(Color.clear)
                }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.page.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .task(id: id) { await model.watch(id: id) }
    }
}

private struct LiveSetRow: View {
    let set: StrengthViewSet

    var body: some View {
        HStack(spacing: 8) {
            if set.kind != "working" {
                Text(tr("strength_kind_\(set.kind)")).foregroundStyle(Palette.textMuted)
            }
            if let weight = set.weightKg { Text(verbatim: StrengthUI.weightIn(weight, set.enteredUnit)) }
            if let reps = set.reps {
                Text(verbatim: set.weightKg != nil ? "× \(reps)" : "\(reps) \(tr("strength_reps_unit"))")
            }
            if let effort = StrengthUI.effortText(rpe: set.rpe, rir: set.rir) {
                Text(verbatim: effort).foregroundStyle(Palette.textMuted)
            }
            if let duration = set.durationSeconds { Text(verbatim: StrengthUI.clock(duration)) }
            if let distance = set.distanceM { Text(tr("strength_value_metres", StrengthUI.weightText(distance))) }
            if !set.records.isEmpty {
                Text(tr("strength_pr_badge")).foregroundStyle(Palette.medalGold)
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }
}
