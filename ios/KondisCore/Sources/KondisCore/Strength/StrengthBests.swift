import Foundation

// A lift's records for the best-efforts screen, mirroring the Android client's app.kondis.strength
// StrengthBestsModels: `GET /strength/bests` and `GET /strength/exercises/{id}`.

/// A lift's all-time bests, as `GET /strength/bests` lists them, lifts trained most lately first.
public struct LiftBests: Decodable, Hashable, Sendable {
    public var exercise: StrengthExercise
    public var e1rm: BestLift?
    public var heaviest: BestLift?
    public var lastTrainedAt: String?
}

public struct BestLift: Decodable, Hashable, Sendable {
    public var value: Double
    public var weightKg: Double
    public var reps: Int
    public var workoutId: String
    public var achievedAt: String
}

/// One lift's records, estimated max over time and every finished session, from `GET /strength/exercises/{id}`.
public struct ExerciseDetail: Decodable, Hashable, Sendable {
    public var exercise: StrengthExercise
    /// Newest first.
    public var sessions: [ExerciseSession]
    public var e1rmSeries: [E1rmPoint]
    public var heaviest: ExerciseLift?
    public var bestE1rm: ExerciseLift?
    /// Fewest reps first.
    public var repMaxes: [ExerciseLift]
}

extension ExerciseDetail {
    private enum CodingKeys: String, CodingKey {
        case exercise, sessions, e1rmSeries, heaviest, bestE1rm, repMaxes
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        exercise = try c.decode(StrengthExercise.self, forKey: .exercise)
        sessions = try c.decode(.sessions, or: [])
        e1rmSeries = try c.decode(.e1rmSeries, or: [])
        heaviest = try c.decodeIfPresent(ExerciseLift.self, forKey: .heaviest)
        bestE1rm = try c.decodeIfPresent(ExerciseLift.self, forKey: .bestE1rm)
        repMaxes = try c.decode(.repMaxes, or: [])
    }
}

public struct ExerciseLift: Decodable, Hashable, Sendable {
    public var weightKg: Double
    public var reps: Int
    public var workoutId: String
    public var activityId: String?
    public var achievedAt: String
    /// Only on `ExerciseDetail.bestE1rm`.
    public var e1rm: Double?
}

public struct E1rmPoint: Decodable, Hashable, Sendable {
    public var workoutId: String
    public var activityId: String?
    public var startedAt: String
    public var e1rm: Double
    public var weightKg: Double
    public var reps: Int
}

public struct ExerciseSession: Decodable, Hashable, Sendable {
    public var workoutId: String
    public var workoutName: String
    public var activityId: String?
    public var startedAt: String
    public var sets: [ExerciseSessionSet]
    /// "heaviest", "e1rm" or "reps_at_weight": the records the session beat.
    public var records: [String]
}

extension ExerciseSession {
    private enum CodingKeys: String, CodingKey {
        case workoutId, workoutName, activityId, startedAt, sets, records
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        workoutId = try c.decode(String.self, forKey: .workoutId)
        workoutName = try c.decode(String.self, forKey: .workoutName)
        activityId = try c.decodeIfPresent(String.self, forKey: .activityId)
        startedAt = try c.decode(String.self, forKey: .startedAt)
        sets = try c.decode(.sets, or: [])
        records = try c.decode(.records, or: [])
    }
}

public struct ExerciseSessionSet: Decodable, Hashable, Sendable {
    public var kind: String
    public var weightKg: Double?
    public var reps: Int?
    public var durationSeconds: Int?
    public var rpe: Double?
    public var rir: Int?
    public var failed: Bool
}

extension ExerciseSessionSet {
    private enum CodingKeys: String, CodingKey {
        case kind, weightKg, reps, durationSeconds, rpe, rir, failed
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        weightKg = try c.decodeIfPresent(Double.self, forKey: .weightKg)
        reps = try c.decodeIfPresent(Int.self, forKey: .reps)
        durationSeconds = try c.decodeIfPresent(Int.self, forKey: .durationSeconds)
        rpe = try c.decodeIfPresent(Double.self, forKey: .rpe)
        rir = try c.decodeIfPresent(Int.self, forKey: .rir)
        failed = try c.decode(.failed, or: false)
    }
}

/// A lift the lifter can pick on the best-efforts screen.
public struct LiftChoice: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// The lifts to pick from: those with a heaviest set on record, trained most lately first, and the lift on show
/// added at the end when it has no record yet, so the picker still shows it.
public func liftChoices(_ bests: [LiftBests]?, showing detail: ExerciseDetail?) -> [LiftChoice] {
    let lifts = (bests ?? []).filter { $0.heaviest != nil }.map { LiftChoice(id: $0.exercise.id, name: $0.exercise.name) }
    guard let detail, !lifts.contains(where: { $0.id == detail.exercise.id }) else { return lifts }
    return lifts + [LiftChoice(id: detail.exercise.id, name: detail.exercise.name)]
}

/// An estimated max in `unit`, rounded to a whole kilo or pound: a decimal would claim more than it knows.
public func estimateIn(_ kg: Double, _ unit: String) -> String {
    "\(strengthRoundToInt(unit == "lb" ? kg / KG_PER_LB : kg)) \(unit)"
}

/// A run of identical sets in a past session, written once: "75 kg × 5 · 3 sets".
public struct StrengthSetGroup: Hashable, Sendable {
    public var label: String
    public var count: Int
    public var failed: Bool

    public init(label: String, count: Int, failed: Bool) {
        self.label = label
        self.count = count
        self.failed = failed
    }
}

/// Runs of identical sets, each written by `label`, as one group each. Warm-ups are left out: they get a count of
/// their own. A failed set never joins a set that went up.
public func strengthSetGroups(
    _ sets: [ExerciseSessionSet],
    label: (ExerciseSessionSet) -> String
) -> [StrengthSetGroup] {
    var groups: [StrengthSetGroup] = []
    for set in sets where set.kind != "warmup" {
        let text = label(set)
        if let last = groups.last, last.label == text, last.failed == set.failed {
            groups[groups.count - 1].count += 1
        } else {
            groups.append(StrengthSetGroup(label: text, count: 1, failed: set.failed))
        }
    }
    return groups
}

/// The heaviest working set a session lifted that went up with reps, for the weight chart; nil when none did.
public func heaviestWorkingKg(_ session: ExerciseSession) -> Double? {
    session.sets
        .filter { $0.kind != "warmup" && !$0.failed && ($0.weightKg ?? 0) > 0 && ($0.reps ?? 0) > 0 }
        .compactMap(\.weightKg)
        .max()
}

/// A bodyweight lift only records the weight added, so an estimated max of it means nothing.
public func isAddedWeight(_ exercise: StrengthExercise) -> Bool {
    exercise.measure == "bodyweight_reps"
}

/// A weight the lifter lifted in [unit]. For a bodyweight lift it is the weight added, with a plus, and
/// `bodyweight` (the `strength_bodyweight` text) when nothing was added, rather than "+0 kg".
public func liftWeight(_ kg: Double, added: Bool, unit: String, bodyweight: String) -> String {
    if !added { return weightIn(kg, unit) }
    return kg <= 0 ? bodyweight : "+" + weightIn(kg, unit)
}

/// A point of a lift's progress chart and the workout it came from, so the chart can follow the past workouts.
public struct StrengthChartPoint: Hashable, Sendable {
    public let workoutId: String
    public let point: ProgressPoint

    public init(workoutId: String, point: ProgressPoint) {
        self.workoutId = workoutId
        self.point = point
    }
}

/// The points of a lift's progress chart, oldest first, each with its workout: the heaviest working set of each
/// session [byWeight], leaving out sessions with none, else the estimated max of each workout that has one.
public func strengthProgress(
    _ detail: ExerciseDetail,
    byWeight: Bool,
    date: (String) -> Date? = KondisDate.parse
) -> [StrengthChartPoint] {
    let points: [StrengthChartPoint] = byWeight
        ? detail.sessions.compactMap { session in
            guard let kg = heaviestWorkingKg(session), let at = date(session.startedAt) else { return nil }
            return StrengthChartPoint(workoutId: session.workoutId, point: ProgressPoint(at: at, value: kg))
        }
        : detail.e1rmSeries.compactMap { estimate in
            date(estimate.startedAt).map {
                StrengthChartPoint(workoutId: estimate.workoutId, point: ProgressPoint(at: $0, value: estimate.e1rm))
            }
        }
    return points.sorted { $0.point.at < $1.point.at }
}

/// The points of a lift's progress chart, oldest first: the heaviest working set of each session [byWeight],
/// else the estimated max of each.
public func strengthProgressPoints(_ detail: ExerciseDetail, byWeight: Bool) -> [ProgressPoint] {
    strengthProgress(detail, byWeight: byWeight).map(\.point)
}

/// The newest estimated max on record.
public func latestE1rm(_ detail: ExerciseDetail, date: (String) -> Date? = KondisDate.parse) -> E1rmPoint? {
    detail.e1rmSeries.max {
        (date($0.startedAt) ?? .distantPast) < (date($1.startedAt) ?? .distantPast)
    }
}

/// How much of the best estimated max the latest one is, in whole percent.
public func percentOfBest(_ latest: Double, best: Double) -> Int {
    best > 0 ? Int((latest / best * 100).rounded()) : 0
}
