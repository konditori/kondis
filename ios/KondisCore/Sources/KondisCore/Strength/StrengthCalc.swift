import Foundation

/// Plates on each side and what they add up to. Every weight is in the unit the plates were given in, so a load
/// worked out in pounds is in pounds throughout.
public struct PlateLoad: Hashable, Sendable {
    public var perSide: [PlateStock]
    public var totalKg: Double
    public var shortKg: Double

    public init(perSide: [PlateStock], totalKg: Double, shortKg: Double) {
        self.perSide = perSide
        self.totalKg = totalKg
        self.shortKg = shortKg
    }
}

public let KG_PER_LB = 0.45359237

/// A bar in pounds: the lifter's bar rounded to the nearest 5 lb, so 20 kg is the US 45 lb bar.
public func barInLb(_ barKg: Double) -> Double {
    Double(strengthRoundToInt(barKg / KG_PER_LB / 5)) * 5.0
}

/// The bar, plates and collar to load a set with, all in `unit`, from a gym of that unit. `collar` is one collar.
public struct PlateKit: Hashable, Sendable {
    public var unit: String
    public var bar: Double
    public var plates: [GymPlate]
    public var collar: Double

    public init(_ unit: String, _ bar: Double, _ plates: [GymPlate], _ collar: Double = 0.0) {
        self.unit = unit
        self.bar = bar
        self.plates = plates
        self.collar = collar
    }

    public init(unit: String, bar: Double, plates: [GymPlate], collar: Double = 0.0) {
        self.init(unit, bar, plates, collar)
    }

    public func fromKg(_ kg: Double) -> Double { unit == "lb" ? kg / KG_PER_LB : kg }

    public func toKg(_ weight: Double) -> Double { unit == "lb" ? weight * KG_PER_LB : weight }

    /// The plates as counts owned, a plate with no limit counted as more than any bar takes.
    private var stock: [PlateStock] { plates.map { PlateStock($0.weight, $0.count ?? UNLIMITED_PLATES) } }

    /// The plates for a weight in kilos, the bar alone when there is none.
    public func load(_ weightKg: Double?) -> PlateLoad { loadIn(weightKg.map(fromKg) ?? bar) }

    /// The plates for a weight in `unit`.
    public func loadIn(_ weight: Double) -> PlateLoad { loadPlates(weight, bar, stock, collar) }

    /// The colour the lifter gave plates of `weight`, or nil for the usual one.
    public func colour(_ weight: Double) -> String? { plates.first { $0.weight == weight }?.color }

    /// `load` with its plates in kilos, for drawings that size and colour plates by kilo.
    public func drawn(_ load: PlateLoad) -> PlateLoad {
        guard unit == "lb" else { return load }
        var drawn = load
        drawn.perSide = load.perSide.map { PlateStock($0.weightKg * KG_PER_LB, $0.count) }
        return drawn
    }
}

/// What a set in `unit` loads from: the active gym of that unit. An exercise's own bar, `exerciseBarKg`, wins over
/// the gym's; in pounds it becomes the gym's bar nearest to it.
public func plateKit(unit: String, exerciseBarKg: Double?, preferences: StrengthPreferences) -> PlateKit {
    gymKit(preferences.gymList().activeGym(unit), exerciseBarKg: exerciseBarKg)
}

public func gymKit(_ gym: Gym, exerciseBarKg: Double? = nil) -> PlateKit {
    let bar: Double
    if let exerciseBarKg {
        bar = gym.unit == "lb" ? (nearestBar(gym.bars, exerciseBarKg / KG_PER_LB) ?? gym.bar) : exerciseBarKg
    } else {
        bar = gym.bar
    }
    return PlateKit(gym.unit, bar, gym.plates, gym.collarOn ? gym.collar : 0.0)
}

/// A weight already in `unit` with the unit after it, such as "2.5 kg".
public func weightWith(_ weight: Double, _ unit: String) -> String { "\(weightText(weight)) \(unit)" }

/// A weight in kilos written in `unit`, "kg" or "lb".
public func weightIn(_ kg: Double, _ unit: String) -> String {
    unit == "lb" ? "\(weightText(kg / KG_PER_LB)) lb" : "\(weightText(kg)) kg"
}

/// The unit new sets start in: that of the workout's last set with a weight, so a workout in a pound gym stays in
/// pounds, else `fallback`, the lifter's own units.
public func workoutUnit(_ workout: StrengthWorkout, _ fallback: String) -> String {
    workout.blocks
        .sorted { $0.position < $1.position }
        .flatMap { block in block.sets.sorted { $0.position < $1.position } }
        .last { $0.weightKg != nil }?
        .enteredUnit ?? fallback
}

/// The one unit all of `units` share, or nil when they differ or there are none.
public func sharedUnit(_ units: [String]) -> String? {
    let distinct = Set(units)
    return distinct.count == 1 ? distinct.first : nil
}

public func loadPlates(_ target: Double, _ bar: Double, _ plates: [PlateStock], _ collar: Double = 0.0) -> PlateLoad {
    let fixed = grams(bar) + 2 * grams(collar)
    var remaining = max((grams(target) - fixed) / 2, 0)
    var side: [PlateStock] = []
    for plate in plates.sorted(by: { $0.weightKg > $1.weightKg }) {
        let weight = grams(plate.weightKg)
        if weight <= 0 { continue }
        let count = min(plate.count / 2, remaining / weight)
        if count <= 0 { continue }
        remaining -= count * weight
        side.append(PlateStock(plate.weightKg, count))
    }
    let total = fixed + 2 * side.reduce(0) { $0 + grams($1.weightKg) * $1.count }
    return PlateLoad(perSide: side, totalKg: Double(total) / 1000.0, shortKg: Double(max(grams(target) - total, 0)) / 1000.0)
}

public func estimatedMax(_ weight: Double, _ reps: Int, _ formula: String) -> Double? {
    guard (1 ... 12).contains(reps), weight > 0 else { return nil }
    if reps == 1 { return weight }
    let estimate = formula == "brzycki" ? weight * 36 / Double(37 - reps) : weight * (1 + Double(reps) / 30.0)
    return Double(strengthRoundToInt(estimate * 100)) / 100.0
}

/// One step of a warm-up toward a working weight: a share of it, and the reps to do there.
public struct WarmupStep: Codable, Hashable, Sendable {
    public var percent: Double
    public var reps: Int

    public init(_ percent: Double, _ reps: Int) {
        self.percent = percent
        self.reps = reps
    }

    public init(percent: Double, reps: Int) {
        self.init(percent, reps)
    }
}

public let DEFAULT_WARMUP_SCHEME = [WarmupStep(0, 10), WarmupStep(40, 5), WarmupStep(60, 3), WarmupStep(75, 2), WarmupStep(85, 1)]

/// A warm-up set: a weight in the unit the working weight was given in, and its reps.
public struct WarmupSet: Hashable, Sendable {
    public var weight: Double
    public var reps: Int

    public init(_ weight: Double, _ reps: Int) {
        self.weight = weight
        self.reps = reps
    }
}

/// Warm-up sets toward a working weight, as the server's `generateWarmups`. A step at 0% is the empty bar.
/// Weights round down to what the smallest plate pair can load, and steps that land on the bar or at the
/// working weight are dropped. Works in any one unit; for a lift without a bar, pass 0 as the bar and half
/// the weight step as the plate.
public func generateWarmups(
    _ working: Double,
    _ bar: Double,
    _ smallestPlate: Double,
    _ scheme: [WarmupStep] = DEFAULT_WARMUP_SCHEME
) -> [WarmupSet] {
    let step = 2 * grams(smallestPlate)
    let barGrams = grams(bar)
    let workingGrams = grams(working)
    if workingGrams <= barGrams || step <= 0 { return [] }
    var sets: [WarmupSet] = []
    var previous = -1
    for warmup in scheme {
        var weight: Int
        if warmup.percent == 0 {
            weight = barGrams
        } else {
            let share = strengthRoundToInt(Double(workingGrams) * warmup.percent / 100)
            weight = barGrams + Int((Double(share - barGrams) / Double(step)).rounded(.down)) * step
            if weight <= barGrams { continue }
        }
        weight = max(weight, barGrams)
        // With no bar (dumbbells, a machine) a step at 0% would be an empty set.
        if weight <= 0 || weight >= workingGrams || weight <= previous { continue }
        sets.append(WarmupSet(Double(weight) / 1000.0, warmup.reps))
        previous = weight
    }
    return sets
}

/// Reps the lifter had left in a set: RIR as logged, or 10 minus the RPE. Nil when neither is logged, or when
/// it is more than 4, which is too far from failure for an estimate to mean anything.
public func repsInReserve(rpe: Double?, rir: Int?) -> Double? {
    let reserve = rir.map(Double.init) ?? rpe.map { 10 - $0 }
    guard let reserve, reserve >= 0, reserve <= 4 else { return nil }
    return reserve
}

/// The one-rep max a set suggests once the reps the lifter had left are counted, as an RPE chart reads it:
/// 100 kg × 5 at RPE 8 is taken as 7 reps to failure. Nil without an effort, or past 12 reps to failure.
/// Records never use it: an RPE is the lifter's own guess, and records only count reps that were done.
public func estimateWithEffort(_ weight: Double, _ reps: Int, rpe: Double?, rir: Int?, _ formula: String) -> Double? {
    guard let reserve = repsInReserve(rpe: rpe, rir: rir), weight > 0, reps >= 1 else { return nil }
    let toFailure = Double(reps) + reserve
    if toFailure > 12 { return nil }
    if toFailure == 1 { return weight }
    let estimate = formula == "brzycki" ? weight * 36 / (37 - toFailure) : weight * (1 + toFailure / 30.0)
    return Double(strengthRoundToInt(estimate * 100)) / 100.0
}

/// How one set compares with the lifter's history, for the numbers shown while logging it.
public struct SetStats: Hashable, Sendable {
    /// The set's estimated one-rep max from the reps done.
    public var e1rm: Double?
    /// The estimate with the reps in reserve counted, when an RPE or RIR is logged.
    public var effortE1rm: Double?
    /// The best estimate before this workout.
    public var bestE1rm: Double?
    /// `e1rm` as a whole percentage of `bestE1rm`.
    public var percentOfBest: Int?
    /// The most reps done before this workout at this weight or heavier; nil when nothing that heavy was lifted.
    public var bestReps: Int?

    public init(e1rm: Double?, effortE1rm: Double?, bestE1rm: Double?, percentOfBest: Int?, bestReps: Int?) {
        self.e1rm = e1rm
        self.effortE1rm = effortE1rm
        self.bestE1rm = bestE1rm
        self.percentOfBest = percentOfBest
        self.bestReps = bestReps
    }
}

/// The server's `setStats`: a set of `weightKg` × `reps` against the bests from before this workout.
public func setStats(
    _ history: StrengthBests,
    weightKg: Double?,
    reps: Int?,
    rpe: Double?,
    rir: Int?,
    _ formula: String
) -> SetStats? {
    guard let weightKg, weightKg > 0, let reps, reps >= 1 else { return nil }
    let e1rm = estimatedMax(weightKg, reps, formula)
    var percent: Int?
    if let e1rm, let best = history.e1rm { percent = strengthRoundToInt(e1rm / best * 100) }
    return SetStats(
        e1rm: e1rm,
        effortE1rm: estimateWithEffort(weightKg, reps, rpe: rpe, rir: rir, formula),
        bestE1rm: history.e1rm,
        percentOfBest: percent,
        bestReps: history.repsByWeight.filter { grams($0.weightKg) >= grams(weightKg) }.map(\.reps).max()
    )
}

/// Sets that are records, and open sets that would be one with their values or targets.
public struct LocalRecords: Hashable, Sendable {
    public var done: Set<String>
    public var pending: Set<String>

    public init(done: Set<String> = [], pending: Set<String> = []) {
        self.done = done
        self.pending = pending
    }
}

/// Records as the server finds them: done sets in order against the history and the done sets before them.
/// With no history the first set is a record, as in StrengthLog. An open set that would be a record is
/// pending when its values, or else its targets, beat the history, every done set and the open sets above
/// it, so four planned sets of 40 × 5 on a new lift show PR on the first one only.
public func localRecords(_ document: StrengthDocument) -> LocalRecords {
    let formula = document.context.preferences.e1rmFormula
    var history = Dictionary(document.context.bests.map { ($0.exerciseId, $0) }, uniquingKeysWith: { _, last in last })
    var done = Set<String>()
    var pending = Set<String>()
    for block in document.workout.blocks {
        var best = history[block.exerciseId] ?? StrengthBests(exerciseId: block.exerciseId)
        let finished = block.sets.filter { $0.completedAt != nil }
        let open = block.sets.filter { $0.completedAt == nil }
        for set in finished {
            if isRecord(best, set, formula) { done.insert(set.id) }
            best = withSet(best, set, formula)
        }
        history[block.exerciseId] = best
        for set in open {
            if isRecord(best, set, formula) { pending.insert(set.id) }
            best = withSet(best, set, formula)
        }
    }
    return LocalRecords(done: done, pending: pending)
}

/// The weight and reps a set counts with for records, or nil when it does not count.
private func recordLift(_ set: StrengthSet) -> (weight: Double, reps: Int)? {
    guard let weight = set.weightKg ?? set.targetWeightKg, let reps = set.reps ?? set.targetReps else { return nil }
    if set.kind != "working" || set.failed || weight <= 0 || reps <= 0 { return nil }
    return (weight, reps)
}

private func isRecord(_ best: StrengthBests, _ set: StrengthSet, _ formula: String) -> Bool {
    guard let lift = recordLift(set) else { return false }
    let (weight, reps) = lift
    let e1rm = estimatedMax(weight, reps, formula)
    let previousReps = best.repsByWeight.filter { grams($0.weightKg) >= grams(weight) }.map(\.reps).max()
    if let e1rm, best.e1rm.map({ e1rm > $0 }) ?? true { return true }
    guard let heaviest = best.heaviestKg else { return true }
    if grams(weight) > grams(heaviest) { return true }
    if let previousReps, reps > previousReps { return true }
    return false
}

private func withSet(_ best: StrengthBests, _ set: StrengthSet, _ formula: String) -> StrengthBests {
    guard let lift = recordLift(set) else { return best }
    let (weight, reps) = lift
    var next = best
    next.e1rm = [best.e1rm, estimatedMax(weight, reps, formula)].compactMap { $0 }.max()
    next.heaviestKg = max(best.heaviestKg ?? 0.0, weight)
    next.repsByWeight = best.repsByWeight + [RepsAtWeight(weight, reps)]
    return next
}

/// Seconds the workout has run at `now`, its pauses left out.
public func workoutSeconds(_ workout: StrengthWorkout, now: Date) -> Int64 {
    guard let start = KondisDate.parse(workout.startedAt) else { return 0 }
    let end = workout.pausedAt.flatMap(KondisDate.parse) ?? now
    return Int64(max(strengthWholeSeconds(end.timeIntervalSince(start)) - workout.pausedSeconds, 0))
}

/// "mm:ss", or "h:mm:ss" from an hour on.
public func clock(_ seconds: Int64) -> String {
    let safe = max(seconds, 0)
    let minutes = safe / 60
    func two(_ value: Int64) -> String { value < 10 ? "0\(value)" : "\(value)" }
    if minutes >= 60 { return "\(minutes / 60):\(two(minutes % 60)):\(two(safe % 60))" }
    return "\(two(minutes)):\(two(safe % 60))"
}

/// A weight with at most two decimals and no trailing zeros: "102.5", "100", "" for none.
public func weightText(_ weight: Double?) -> String {
    guard let weight, weight.isFinite else { return "" }
    // Rounded half up from the shortest decimal form, as Java's "%.2f" does, so 1.125 shows as 1.13.
    guard var exact = Decimal(string: "\(weight)", locale: Locale(identifier: "en_US_POSIX")) else { return "" }
    var rounded = Decimal()
    NSDecimalRound(&rounded, &exact, 2, .plain)
    let text = "\(rounded)"
    return text == "-0" ? "0" : text
}

/// Whole seconds of `interval`, rounded down as java.time.Duration counts them.
func strengthWholeSeconds(_ interval: TimeInterval) -> Int {
    guard interval.isFinite else { return 0 }
    return Int(interval.rounded(.down))
}

/// Kotlin's roundToInt: half up, and 0 for a value that is not a number.
func strengthRoundToInt(_ value: Double) -> Int {
    guard value.isFinite else { return 0 }
    return Int((value + 0.5).rounded(.down))
}

/// A weight in thousandths, so equal weights compare equal.
func grams(_ kg: Double) -> Int { strengthRoundToInt(kg * 1000) }
