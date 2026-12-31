import Foundation

// What the workout screen works out for the lifter: warm-ups toward the first working set, the scale a set's
// effort reads on, and how a set compares with the lifter's history. The web and Android clients follow the
// same rules.

/// The RPE to aim for from an effort logged before: the RPE, or 10 minus the RIR.
public func targetRpe(rpe: Double?, rir: Int?) -> Double? {
    rpe ?? rir.map { max(1, 10 - Double($0)) }
}

/// The scale, "rpe" or "rir", a set's effort reads on: the set's own, then another set's in the block, then
/// the scale the lifter picked for the exercise, RPE when nothing says.
public func effortScale(_ set: StrengthSet, in block: StrengthBlock, exercise: StrengthExercise?) -> String {
    loggedScale(set, in: block, exercise: exercise) ?? "rpe"
}

/// The scale the effort picker opens on: as `effortScale`, but nil, so the picker starts off, when nothing
/// about the set, its block or its exercise says the lifter rates effort.
public func loggedScale(_ set: StrengthSet, in block: StrengthBlock, exercise: StrengthExercise?) -> String? {
    if set.rir != nil { return "rir" }
    if set.rpe != nil { return "rpe" }
    if block.sets.contains(where: { $0.rir != nil }) { return "rir" }
    if block.sets.contains(where: { $0.rpe != nil }) { return "rpe" }
    if let effort = exercise?.preference?.effort, effort == "rpe" || effort == "rir" { return effort }
    return set.targetRpe == nil ? nil : "rpe"
}

/// Warm-ups toward a block's first working set: the open warm-ups they replace and the sets to add.
public struct WarmupPlan: Hashable, Sendable {
    /// The working weight they lead to, in `unit`.
    public var working: Double
    public var unit: String
    public var removed: [String]
    public var sets: [StrengthSet]
}

/// Warm-ups toward the first working set of `block` of the workout open in `document`.
public func warmupPlan(_ document: StrengthDocument, _ block: StrengthBlock) -> WarmupPlan? {
    warmupPlan(
        block,
        exercise: document.context.exercises.first { $0.id == block.exerciseId },
        preferences: document.context.preferences
    )
}

/// Warm-ups toward the first working set of `block`, or nil when there is nothing to add. Only a lift of
/// weight and reps gets them. A barbell lift steps by the smallest pair of plates the active gym of the set's
/// unit has, from its bar; anything else from zero by the exercise's weight step. Warm-ups already done stay,
/// and only steps heavier than them are added; open warm-ups are replaced.
func warmupPlan(
    _ block: StrengthBlock,
    exercise: StrengthExercise?,
    preferences: StrengthPreferences
) -> WarmupPlan? {
    guard let exercise, exercise.measure == "weight_reps" else { return nil }
    let sets = block.sets.sorted { $0.position < $1.position }
    guard let first = sets.first(where: { $0.kind == "working" && ($0.weightKg ?? $0.targetWeightKg ?? 0) > 0 }),
          let workingKg = first.weightKg ?? first.targetWeightKg
    else { return nil }
    let unit = first.enteredUnit == "lb" ? "lb" : "kg"
    func inUnit(_ kg: Double) -> Double { unit == "lb" ? kg / KG_PER_LB : kg }
    let bar: Double
    let smallestPlate: Double
    if exercise.equipment == "barbell" {
        let kit = plateKit(unit: unit, exerciseBarKg: exercise.preference?.barKg, preferences: preferences)
        bar = kit.bar
        smallestPlate = kit.plates.filter { $0.weight > 0 && ($0.count ?? Int.max) >= 2 }.map(\.weight).min()
            ?? (unit == "lb" ? 2.5 : 1.25)
    } else {
        bar = 0
        smallestPlate = (exercise.preference?.incrementKg.map(inUnit) ?? (unit == "lb" ? 5 : 2.5)) / 2
    }
    let scheme = exercise.preference?.warmupScheme.flatMap { $0.isEmpty ? nil : $0 } ?? DEFAULT_WARMUP_SCHEME
    let working = inUnit(workingKg)
    let done = sets.filter { $0.kind == "warmup" && $0.completedAt != nil }
    let heaviestDone = done.compactMap { $0.weightKg.map(inUnit) }.max()
    let steps = generateWarmups(working, bar, smallestPlate, scheme).filter { step in
        heaviestDone.map { grams(step.weight) > grams($0) } ?? true
    }
    guard !steps.isEmpty else { return nil }
    // After the warm-ups already done and before the first set that is not a warm-up.
    let upper = sets.first { $0.kind != "warmup" }?.position ?? first.position
    let lower = done.map(\.position).filter { $0 < upper }.max() ?? (upper - 1)
    let added = steps.enumerated().map { index, step in
        StrengthSet(
            id: strengthId(),
            position: lower + (upper - lower) * Double(index + 1) / Double(steps.count + 1),
            kind: "warmup",
            weightKg: unit == "lb" ? step.weight * KG_PER_LB : step.weight,
            enteredUnit: unit,
            reps: step.reps
        )
    }
    let removed = sets.filter { $0.kind == "warmup" && $0.completedAt == nil }.map(\.id)
    return WarmupPlan(working: working, unit: unit, removed: removed, sets: added)
}

/// The edits that carry out `plan` on `blockId`: the open warm-ups go, the new ones come.
public func warmupOps(_ plan: WarmupPlan, blockId: String) -> [[String: JSONValue]] {
    plan.removed.map { removeStrengthItem("set.delete", $0) } + plan.sets.map { setUpsert(blockId, $0) }
}

/// What the set options show of a set against the lifter's history, for a working or drop set with a weight
/// and reps (its targets when it has none yet). `hasHistory` is false for a lift never done before.
public struct LiftStats: Hashable, Sendable {
    public var stats: SetStats
    public var hasHistory: Bool
    /// The set's weight in kilos, for "most reps at 100 kg".
    public var weightKg: Double
}

public func liftStats(_ document: StrengthDocument, _ block: StrengthBlock, _ set: StrengthSet) -> LiftStats? {
    guard set.kind == "working" || set.kind == "drop" else { return nil }
    let history = document.context.bests.first { $0.exerciseId == block.exerciseId }
        ?? StrengthBests(exerciseId: block.exerciseId)
    let weightKg = set.weightKg ?? set.targetWeightKg
    guard let stats = setStats(
        history,
        weightKg: weightKg,
        reps: set.reps ?? set.targetReps,
        rpe: set.rpe,
        rir: set.rir,
        document.context.preferences.e1rmFormula
    ), let weightKg else { return nil }
    return LiftStats(
        stats: stats,
        hasHistory: history.e1rm != nil || !history.repsByWeight.isEmpty,
        weightKg: weightKg
    )
}
