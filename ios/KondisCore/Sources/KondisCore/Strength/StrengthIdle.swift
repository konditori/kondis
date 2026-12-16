import Foundation

/// What the idle reminder remembers between launches: the workout it last saw, a fingerprint of that workout's
/// content, and when the content last changed.
public struct StrengthIdleState: Codable, Hashable, Sendable {
    public var id: String
    public var state: String
    public var since: Date

    public init(id: String, state: String, since: Date) {
        self.id = id
        self.state = state
        self.since = since
    }
}

/// "Are you still working out?", as StrengthLog asks: once a workout has gone `IDLE` without a change, so one
/// left running by mistake gets finished or discarded before it runs for hours. Asked once per quiet spell;
/// the next change starts the clock again. The notifications themselves are the app's; this decides when.
public enum StrengthIdleReminder {
    /// How long a workout may go without a change before the app asks if it is still going.
    public static let IDLE: TimeInterval = 30 * 60

    /// What to do with the reminder after the cached workout became `workout`.
    public enum Plan: Hashable, Sendable {
        /// No workout: forget it and take any reminder away.
        case cancel
        /// Keep `state`; ask at `due` unless that has passed. `changed` means the workout changed since it was
        /// last seen, so a reminder already shown is out of date.
        case schedule(state: StrengthIdleState, due: Date, changed: Bool)
    }

    public static func plan(_ workout: StrengthWorkout?, seen: StrengthIdleState?, now: Date = Date()) -> Plan {
        guard let workout else { return .cancel }
        // The workout's own content, not its revision, so a change made offline counts before it syncs.
        let state = fingerprint(workout)
        let changed = seen?.id != workout.id || seen?.state != state
        let current: StrengthIdleState
        if !changed, let seen {
            current = seen
        } else {
            current = StrengthIdleState(id: workout.id, state: state, since: now)
        }
        return .schedule(state: current, due: due(workout, seen: current), changed: changed)
    }

    /// Whether to ask now: the workout has gone `IDLE` without a change.
    public static func shouldRemind(_ workout: StrengthWorkout, seen: StrengthIdleState?, now: Date = Date()) -> Bool {
        now >= due(workout, seen: seen)
    }

    /// When to ask: `IDLE` after the last change.
    public static func due(_ workout: StrengthWorkout, seen: StrengthIdleState?) -> Date {
        lastChange(workout, seen: seen).addingTimeInterval(IDLE)
    }

    /// When the workout last changed: a set checked off, or any edit here or on another device (the workout
    /// then differs from the one seen before). The ticking clock is no change.
    public static func lastChange(_ workout: StrengthWorkout, seen: StrengthIdleState?) -> Date {
        let checked = workout.blocks.flatMap(\.sets).compactMap { $0.completedAt.flatMap(KondisDate.parse) }
        let started = KondisDate.parse(workout.startedAt).map { [$0] } ?? []
        let since = seen.flatMap { $0.id == workout.id ? $0.since : nil }.map { [$0] } ?? []
        return (checked + started + since).max() ?? .distantPast
    }

    /// A fingerprint of the workout's content that stays the same across launches (a Swift hash does not).
    public static func fingerprint(_ workout: StrengthWorkout) -> String {
        var content = workout
        content.summary = nil
        content.revision = 0
        let data = (try? KondisJSON.encoder().encode(content)) ?? Data()
        // FNV-1a, 64 bits.
        var hash: UInt64 = 0xCBF2_9CE4_8422_2325
        for byte in data {
            hash ^= UInt64(byte)
            hash = hash &* 0x0000_0100_0000_01B3
        }
        return String(hash, radix: 16)
    }
}
