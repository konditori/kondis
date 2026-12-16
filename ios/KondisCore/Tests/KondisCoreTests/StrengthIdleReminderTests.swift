import Foundation
import Testing
@testable import KondisCore

struct StrengthIdleReminderTests {
    private let now = Date()
    private var workout: StrengthWorkout {
        StrengthWorkout(
            id: "w1",
            name: "Legs",
            status: "active",
            startedAt: KondisDate.string(from: now.addingTimeInterval(-3600))
        )
    }

    /// As if the workout last changed at `at`.
    private func quietSince(_ at: Date) -> StrengthIdleState {
        StrengthIdleState(id: workout.id, state: StrengthIdleReminder.fingerprint(workout), since: at)
    }

    @Test func aChangeSchedulesTheQuestionForHalfAnHourLater() {
        guard case let .schedule(state, due, changed) = StrengthIdleReminder.plan(workout, seen: nil, now: now) else {
            Issue.record("A workout must schedule the question")
            return
        }
        #expect(changed)
        #expect(abs(due.timeIntervalSince(now.addingTimeInterval(StrengthIdleReminder.IDLE))) < 5)
        #expect(!StrengthIdleReminder.shouldRemind(workout, seen: state, now: now))
    }

    @Test func asksOnceTheWorkoutHasGoneHalfAnHourWithoutAChange() {
        let seen = quietSince(now.addingTimeInterval(-31 * 60))
        #expect(StrengthIdleReminder.shouldRemind(workout, seen: seen, now: now))
        // Seeing the same workout again is no change: the question stays due.
        guard case let .schedule(state, _, changed) = StrengthIdleReminder.plan(workout, seen: seen, now: now) else {
            Issue.record("A workout must schedule the question")
            return
        }
        #expect(!changed)
        #expect(state == seen)
    }

    @Test func aSetCheckedOffRecentlyHoldsTheQuestionBack() {
        let seen = quietSince(now.addingTimeInterval(-40 * 60))
        var checked = workout
        checked.blocks = [
            StrengthBlock(id: "b1", exerciseId: "squat", position: 1.0, sets: [
                StrengthSet(id: "s1", position: 1.0, completedAt: KondisDate.string(from: now.addingTimeInterval(-5 * 60))),
            ]),
        ]
        #expect(!StrengthIdleReminder.shouldRemind(checked, seen: seen, now: now))
    }

    @Test func anEditStartsTheClockAgain() {
        let seen = quietSince(now.addingTimeInterval(-31 * 60))
        var renamed = workout
        renamed.name = "Heavy legs"
        guard case let .schedule(state, due, changed) = StrengthIdleReminder.plan(renamed, seen: seen, now: now) else {
            Issue.record("A workout must schedule the question")
            return
        }
        #expect(changed)
        #expect(state.since == now)
        #expect(due > now)
    }

    @Test func finishingTheWorkoutTakesTheQuestionAway() {
        #expect(StrengthIdleReminder.plan(nil, seen: quietSince(now.addingTimeInterval(-31 * 60)), now: now) == .cancel)
    }

    @Test func theFingerprintIgnoresTheRevisionAndSummary() {
        var synced = workout
        synced.revision = 7
        synced.summary = StrengthSummary(durationSeconds: 1, workingSets: 1, reps: 1, volumeKg: 1, recordCount: 0)
        #expect(StrengthIdleReminder.fingerprint(synced) == StrengthIdleReminder.fingerprint(workout))
    }
}
