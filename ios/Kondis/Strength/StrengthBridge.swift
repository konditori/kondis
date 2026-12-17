import Foundation
import KondisCore

/// Every call the strength screens make into the strength data layer (StrengthCalc, StrengthGyms and
/// StrengthModel), in one place. The screens and the data layer were ported side by side; keeping the calls
/// here keeps the screens' code in the Kotlin screens' words.
enum StrengthUI {
    static let kgPerLb = 0.45359237

    // MARK: StrengthCalc

    static func clock(_ seconds: Int) -> String { KondisCore.clock(Int64(seconds)) }

    static func weightText(_ weight: Double?) -> String { KondisCore.weightText(weight) }

    /// A weight in kilos written in [unit], "kg" or "lb".
    static func weightIn(_ kg: Double, _ unit: String) -> String { KondisCore.weightIn(kg, unit) }

    /// A weight already in [unit] with the unit after it, such as "2.5 kg".
    static func weightWith(_ weight: Double, _ unit: String) -> String { KondisCore.weightWith(weight, unit) }

    static func workoutSeconds(_ workout: StrengthWorkout, now: Date) -> Int {
        Int(KondisCore.workoutSeconds(workout, now: now))
    }

    static func sharedUnit(_ units: [String]) -> String? { KondisCore.sharedUnit(units) }

    /// An estimated max, good only to the nearest whole kilo or pound: "117 kg".
    static func estimate(_ kg: Double, _ unit: String) -> String {
        "\(Int((unit == "lb" ? kg / kgPerLb : kg).rounded())) \(unit)"
    }

    /// A logged effort as lifters write it, "@8" or "2 RIR"; nil when none is logged.
    static func effortText(rpe: Double?, rir: Int?) -> String? {
        if let rir { return tr("strength_rir_value", String(rir)) }
        if let rpe { return tr("strength_rpe_value", KondisCore.effortNumber(rpe)) }
        return nil
    }

    /// A target RPE on the set's scale: "@8", or "2 RIR" for a lifter who rates in reps in reserve.
    static func targetEffortText(_ targetRpe: Double, scale: String) -> String {
        scale == "rir"
            ? tr("strength_rir_value", KondisCore.effortNumber(max(0, 10 - targetRpe)))
            : tr("strength_rpe_value", KondisCore.effortNumber(targetRpe))
    }

    /// The scale, "rpe" or "rir", a set's effort reads on.
    static func effortScale(_ set: StrengthSet, _ block: StrengthBlock, _ exercise: StrengthExercise?) -> String {
        KondisCore.effortScale(set, in: block, exercise: exercise)
    }

    /// The scale the effort picker opens on, nil to start it off.
    static func loggedScale(_ set: StrengthSet, _ block: StrengthBlock, _ exercise: StrengthExercise?) -> String? {
        KondisCore.loggedScale(set, in: block, exercise: exercise)
    }

    /// How a set compares with the lifter's history, for the set options.
    static func liftStats(_ document: StrengthDocument, _ block: StrengthBlock, _ set: StrengthSet) -> LiftStats? {
        KondisCore.liftStats(document, block, set)
    }

    /// Warm-ups toward the block's first working set, nil when there are none to add.
    static func warmupPlan(_ document: StrengthDocument, _ block: StrengthBlock) -> WarmupPlan? {
        KondisCore.warmupPlan(
            block,
            exercise: document.context.exercises.first { $0.id == block.exerciseId },
            preferences: document.context.preferences
        )
    }

    /// Sets that are records, and open sets that would be one.
    static func records(_ document: StrengthDocument) -> (done: Set<String>, pending: Set<String>) {
        let records = KondisCore.localRecords(document)
        return (records.done, records.pending)
    }

    // MARK: Plates and gyms

    static func plateKit(unit: String, exerciseBarKg: Double?, preferences: StrengthPreferences) -> PlateKit {
        KondisCore.plateKit(unit: unit, exerciseBarKg: exerciseBarKg, preferences: preferences)
    }

    static func gymKit(_ gym: Gym, exerciseBarKg: Double? = nil) -> PlateKit {
        KondisCore.gymKit(gym, exerciseBarKg: exerciseBarKg)
    }

    /// The plates for a weight in kilos, the bar alone when there is none.
    static func load(_ kit: PlateKit, weightKg: Double?) -> PlateLoad { kit.load(weightKg) }

    /// The plates for a weight in the kit's unit.
    static func loadIn(_ kit: PlateKit, _ weight: Double) -> PlateLoad { kit.loadIn(weight) }

    static func fromKg(_ kit: PlateKit, _ kg: Double) -> Double { kit.fromKg(kg) }

    static func toKg(_ kit: PlateKit, _ weight: Double) -> Double { kit.toKg(weight) }

    /// The colour the lifter gave plates of [weight], or nil for the usual one.
    static func colour(_ kit: PlateKit, _ weight: Double) -> String? { kit.colour(weight) }

    static func gyms(_ preferences: StrengthPreferences) -> [Gym] { preferences.gymList() }

    static func activeGym(_ gyms: [Gym], unit: String) -> Gym { gyms.activeGym(unit) }

    static func withGym(_ gyms: [Gym], _ gym: Gym) -> [Gym] { gyms.withGym(gym) }

    static func withActive(_ gyms: [Gym], _ id: String) -> [Gym] { gyms.withActive(id) }

    /// The gyms without [id], or nil when it is the last of its unit.
    static func withoutGym(_ gyms: [Gym], _ id: String) -> [Gym]? { gyms.withoutGym(id) }

    static func newGym(unit: String, name: String?) -> Gym { KondisCore.newGym(unit, name: name) }

    static func gymPlate(weight: Double, count: Int?) -> GymPlate { GymPlate(weight: weight, count: count, color: nil) }

    static var platePalette: [String] { PLATE_PALETTE }

    // MARK: StrengthModel

    /// The error the last action left, as its translation key and reason.
    static func error(_ model: StrengthModel) -> ActionError? { model.error }

    /// Follows the cached workout and keeps it fresh while the record tab shows.
    static func attach(_ model: StrengthModel) async { await model.load() }

    static func start(_ model: StrengthModel, routineId: String?, repeatId: String?) {
        model.start(routineId: routineId, repeatId: repeatId)
    }

    static func addExercise(_ model: StrengthModel, id: String, copy: Bool) { model.addExercise(id: id, copy: copy) }

    /// Notes where the active workout is done, once, while it shows.
    static func locate(_ model: StrengthModel, workoutId: String) async { await model.locate(workoutId: workoutId) }

    static func edit(_ model: StrengthModel, _ block: StrengthBlock, _ set: StrengthSet) { model.edit(block, set) }

    static func removeSet(_ model: StrengthModel, _ id: String) { model.removeSet(id) }

    static func removeExercise(_ model: StrengthModel, _ id: String) { model.removeExercise(id) }

    static func editExercise(_ model: StrengthModel, _ block: StrengthBlock) { model.editExercise(block) }

    static func moveExercise(_ model: StrengthModel, _ block: StrengthBlock, up: Bool) {
        model.moveExercise(block, up: up)
    }

    static func moveSet(_ model: StrengthModel, _ block: StrengthBlock, _ set: StrengthSet, up: Bool) {
        model.moveSet(block, set, up: up)
    }

    static func addSet(_ model: StrengthModel, _ block: StrengthBlock, kind: String = "working") {
        model.addSet(block, kind: kind)
    }

    static func warmUp(_ model: StrengthModel, _ block: StrengthBlock) { model.warmUp(block) }

    /// Checks a set off or opens it again; returns the field still missing ("weight" or "reps") instead.
    static func toggle(_ model: StrengthModel, _ block: StrengthBlock, _ set: StrengthSet) -> String? {
        model.toggle(block, set)
    }

    static func pause(_ model: StrengthModel, _ paused: Bool) { model.pause(paused) }

    static func rest(_ model: StrengthModel, _ seconds: Int) { model.rest(seconds) }

    static func restTimer(_ model: StrengthModel, _ on: Bool) { model.restTimer(on) }

    static func saveGyms(_ model: StrengthModel, _ gyms: [Gym]) { model.saveGyms(gyms) }

    static func finish(
        _ model: StrengthModel,
        name: String,
        notes: String,
        checkIn: StrengthCheckIn,
        complete: Bool,
        onSaved: @escaping (String) -> Void
    ) {
        model.finish(name: name, notes: notes, checkIn: checkIn, complete: complete, onSaved: onSaved)
    }

    static func discard(_ model: StrengthModel) { model.discard() }

    // MARK: Live workouts

    static func liveWorkout(id: String) async throws -> StrengthLiveView {
        try await StrengthRepository.shared.liveWorkout(id: id)
    }

    /// The server's strength events, from `connected` on each reconnect.
    static func strengthEvents() -> AsyncStream<StrengthRealtimeEvent> { StrengthEvents.observe() }
}
