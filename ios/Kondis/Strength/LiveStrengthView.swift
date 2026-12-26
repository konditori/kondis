import KondisCore
import Observation
import SwiftUI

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
            workout = try await StrengthRepository.shared.liveWorkout(id: id)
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
            if let weight = set.weightKg { Text(verbatim: weightIn(weight, set.enteredUnit)) }
            if let reps = set.reps {
                Text(verbatim: set.weightKg != nil ? "× \(reps)" : "\(reps) \(tr("strength_reps_unit"))")
            }
            if let effort = effortText(rpe: set.rpe, rir: set.rir) {
                Text(verbatim: effort).foregroundStyle(Palette.textMuted)
            }
            if let duration = set.durationSeconds { Text(verbatim: clock(duration)) }
            if let distance = set.distanceM { Text(tr("strength_value_metres", weightText(distance))) }
            if !set.records.isEmpty {
                Text(tr("strength_pr_badge")).foregroundStyle(Palette.medalGold)
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }
}
