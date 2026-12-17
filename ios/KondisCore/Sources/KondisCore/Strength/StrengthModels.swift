import Foundation

// Strength training's models, mirroring the Android client's app.kondis.strength.StrengthModels. Fields with a
// default there decode to that default when missing. StrengthSummary and the types it holds live with the
// activity models in Models/Activity.swift.

public struct StrengthExercise: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var equipment: String
    public var measure: String
    public var archived: Bool
    public var useCount: Int
    public var preference: ExercisePreference?

    public init(
        id: String,
        name: String,
        equipment: String,
        measure: String,
        archived: Bool = false,
        useCount: Int = 0,
        preference: ExercisePreference? = nil
    ) {
        self.id = id
        self.name = name
        self.equipment = equipment
        self.measure = measure
        self.archived = archived
        self.useCount = useCount
        self.preference = preference
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        equipment = try c.decode(String.self, forKey: .equipment)
        measure = try c.decode(String.self, forKey: .measure)
        archived = try c.decode(.archived, or: false)
        useCount = try c.decode(.useCount, or: 0)
        preference = try c.decodeIfPresent(ExercisePreference.self, forKey: .preference)
    }
}

public struct ExercisePreference: Codable, Hashable, Sendable {
    public var restSeconds: Int?
    public var barKg: Double?
    public var incrementKg: Double?
    /// The scale the lifter rates the exercise's sets on: "rpe", "rir" or "none". Nil from an older server.
    public var effort: String?
    /// The lifter's own warm-up steps for the exercise, nil for the usual ones.
    public var warmupScheme: [WarmupStep]?

    public init(
        restSeconds: Int? = nil,
        barKg: Double? = nil,
        incrementKg: Double? = nil,
        effort: String? = nil,
        warmupScheme: [WarmupStep]? = nil
    ) {
        self.restSeconds = restSeconds
        self.barKg = barKg
        self.incrementKg = incrementKg
        self.effort = effort
        self.warmupScheme = warmupScheme
    }
}

public struct PlateStock: Codable, Hashable, Sendable {
    public var weightKg: Double
    public var count: Int

    public init(_ weightKg: Double, _ count: Int) {
        self.weightKg = weightKg
        self.count = count
    }

    public init(weightKg: Double, count: Int) {
        self.init(weightKg, count)
    }
}

public struct StrengthPreferences: Codable, Hashable, Sendable {
    public static let defaultPlates = [25.0, 20.0, 15.0, 10.0, 5.0, 2.5, 1.25].map { PlateStock($0, 2) }

    public var defaultRestSeconds: Int
    /// The rest timer is opt in, as in StrengthLog: off, no timer shows and none starts after a set.
    public var restTimer: Bool
    public var autoStartRest: Bool
    public var barKg: Double
    public var collarKg: Double
    public var plates: [PlateStock]
    /// The lifter's gyms for the plate calculator. Empty in a workout cached before gyms: see `gymList()`.
    public var gyms: [Gym]
    public var e1rmFormula: String
    public var keepScreenOn: Bool

    public init(
        defaultRestSeconds: Int = 120,
        restTimer: Bool = false,
        autoStartRest: Bool = true,
        barKg: Double = 20.0,
        collarKg: Double = 0.0,
        plates: [PlateStock] = StrengthPreferences.defaultPlates,
        gyms: [Gym] = [],
        e1rmFormula: String = "epley",
        keepScreenOn: Bool = true
    ) {
        self.defaultRestSeconds = defaultRestSeconds
        self.restTimer = restTimer
        self.autoStartRest = autoStartRest
        self.barKg = barKg
        self.collarKg = collarKg
        self.plates = plates
        self.gyms = gyms
        self.e1rmFormula = e1rmFormula
        self.keepScreenOn = keepScreenOn
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        defaultRestSeconds = try c.decode(.defaultRestSeconds, or: 120)
        restTimer = try c.decode(.restTimer, or: false)
        autoStartRest = try c.decode(.autoStartRest, or: true)
        barKg = try c.decode(.barKg, or: 20.0)
        collarKg = try c.decode(.collarKg, or: 0.0)
        plates = try c.decode(.plates, or: StrengthPreferences.defaultPlates)
        gyms = try c.decode(.gyms, or: [])
        e1rmFormula = try c.decode(.e1rmFormula, or: "epley")
        keepScreenOn = try c.decode(.keepScreenOn, or: true)
    }
}

/// A plate a gym has, in the gym's unit. `count` is how many it owns in all, a side gets half, and nil is no
/// limit. `color` is a `#rrggbb` the lifter picked, or nil for the usual colour of that weight.
public struct GymPlate: Codable, Hashable, Sendable {
    public var weight: Double
    public var count: Int?
    public var color: String?

    public init(_ weight: Double, _ count: Int? = nil, _ color: String? = nil) {
        self.weight = weight
        self.count = count
        self.color = color
    }

    public init(weight: Double, count: Int? = nil, color: String? = nil) {
        self.init(weight, count, color)
    }
}

/// One gym's equipment, as a StrengthLog plate profile, every weight in `unit`. `bar` is the bar the calculator
/// starts on, `collar` one collar's weight, counted while `collarOn`. A nil `name` shows the app's own name for a
/// gym in that unit. One gym per unit is `active`: sets in that unit load from it.
public struct Gym: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String?
    public var unit: String
    public var active: Bool
    public var bars: [Double]
    public var bar: Double
    public var plates: [GymPlate]
    public var collar: Double
    public var collarOn: Bool

    public init(
        id: String,
        name: String? = nil,
        unit: String = "kg",
        active: Bool = false,
        bars: [Double] = [],
        bar: Double = 20.0,
        plates: [GymPlate] = [],
        collar: Double = 0.0,
        collarOn: Bool = false
    ) {
        self.id = id
        self.name = name
        self.unit = unit
        self.active = active
        self.bars = bars
        self.bar = bar
        self.plates = plates
        self.collar = collar
        self.collarOn = collarOn
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        unit = try c.decode(.unit, or: "kg")
        active = try c.decode(.active, or: false)
        bars = try c.decode(.bars, or: [])
        bar = try c.decode(.bar, or: 20.0)
        plates = try c.decode(.plates, or: [])
        collar = try c.decode(.collar, or: 0.0)
        collarOn = try c.decode(.collarOn, or: false)
    }
}

public struct StrengthSet: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var position: Double
    public var kind: String
    public var weightKg: Double?
    public var enteredUnit: String
    public var reps: Int?
    public var durationSeconds: Int?
    public var distanceM: Double?
    public var rpe: Double?
    public var rir: Int?
    public var failed: Bool
    public var maxReps: Bool
    public var note: String?
    public var completedAt: String?
    public var targetWeightKg: Double?
    public var targetReps: Int?
    /// The RPE a routine or an earlier session asked for. The lifter's own goes in `rpe`.
    public var targetRpe: Double?

    public init(
        id: String,
        position: Double,
        kind: String = "working",
        weightKg: Double? = nil,
        enteredUnit: String = "kg",
        reps: Int? = nil,
        durationSeconds: Int? = nil,
        distanceM: Double? = nil,
        rpe: Double? = nil,
        rir: Int? = nil,
        failed: Bool = false,
        maxReps: Bool = false,
        note: String? = nil,
        completedAt: String? = nil,
        targetWeightKg: Double? = nil,
        targetReps: Int? = nil,
        targetRpe: Double? = nil
    ) {
        self.id = id
        self.position = position
        self.kind = kind
        self.weightKg = weightKg
        self.enteredUnit = enteredUnit
        self.reps = reps
        self.durationSeconds = durationSeconds
        self.distanceM = distanceM
        self.rpe = rpe
        self.rir = rir
        self.failed = failed
        self.maxReps = maxReps
        self.note = note
        self.completedAt = completedAt
        self.targetWeightKg = targetWeightKg
        self.targetReps = targetReps
        self.targetRpe = targetRpe
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        position = try c.decode(Double.self, forKey: .position)
        kind = try c.decode(.kind, or: "working")
        weightKg = try c.decodeIfPresent(Double.self, forKey: .weightKg)
        enteredUnit = try c.decode(.enteredUnit, or: "kg")
        reps = try c.decodeIfPresent(Int.self, forKey: .reps)
        durationSeconds = try c.decodeIfPresent(Int.self, forKey: .durationSeconds)
        distanceM = try c.decodeIfPresent(Double.self, forKey: .distanceM)
        rpe = try c.decodeIfPresent(Double.self, forKey: .rpe)
        rir = try c.decodeIfPresent(Int.self, forKey: .rir)
        failed = try c.decode(.failed, or: false)
        maxReps = try c.decode(.maxReps, or: false)
        note = try c.decodeIfPresent(String.self, forKey: .note)
        completedAt = try c.decodeIfPresent(String.self, forKey: .completedAt)
        targetWeightKg = try c.decodeIfPresent(Double.self, forKey: .targetWeightKg)
        targetReps = try c.decodeIfPresent(Int.self, forKey: .targetReps)
        targetRpe = try c.decodeIfPresent(Double.self, forKey: .targetRpe)
    }
}

public struct StrengthBlock: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var exerciseId: String
    public var position: Double
    public var supersetKey: String?
    public var restSeconds: Int?
    public var note: String?
    public var sets: [StrengthSet]

    public init(
        id: String,
        exerciseId: String,
        position: Double,
        supersetKey: String? = nil,
        restSeconds: Int? = nil,
        note: String? = nil,
        sets: [StrengthSet] = []
    ) {
        self.id = id
        self.exerciseId = exerciseId
        self.position = position
        self.supersetKey = supersetKey
        self.restSeconds = restSeconds
        self.note = note
        self.sets = sets
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        exerciseId = try c.decode(String.self, forKey: .exerciseId)
        position = try c.decode(Double.self, forKey: .position)
        supersetKey = try c.decodeIfPresent(String.self, forKey: .supersetKey)
        restSeconds = try c.decodeIfPresent(Int.self, forKey: .restSeconds)
        note = try c.decodeIfPresent(String.self, forKey: .note)
        sets = try c.decode(.sets, or: [])
    }
}

public struct StrengthRecord: Codable, Hashable, Sendable {
    public var setId: String
    public var exerciseId: String
    public var kind: String
    public var value: Double

    public init(setId: String, exerciseId: String, kind: String, value: Double) {
        self.setId = setId
        self.exerciseId = exerciseId
        self.kind = kind
        self.value = value
    }
}

public struct StrengthLiveSet: Codable, Hashable, Sendable {
    public var exerciseName: String
    public var weightKg: Double?
    public var enteredUnit: String
    public var reps: Int?

    public init(exerciseName: String, weightKg: Double? = nil, enteredUnit: String = "kg", reps: Int? = nil) {
        self.exerciseName = exerciseName
        self.weightKg = weightKg
        self.enteredUnit = enteredUnit
        self.reps = reps
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        exerciseName = try c.decode(String.self, forKey: .exerciseName)
        weightKg = try c.decodeIfPresent(Double.self, forKey: .weightKg)
        enteredUnit = try c.decode(.enteredUnit, or: "kg")
        reps = try c.decodeIfPresent(Int.self, forKey: .reps)
    }
}

public struct StrengthLiveExercise: Codable, Hashable, Sendable {
    public var exerciseName: String
    public var marks: [String]

    public init(exerciseName: String, marks: [String]) {
        self.exerciseName = exerciseName
        self.marks = marks
    }
}

public struct StrengthLiveProgress: Codable, Hashable, Sendable {
    public var workoutId: String
    public var workoutName: String
    public var pausedSeconds: Int
    public var pausedAt: String?
    public var lastSet: StrengthLiveSet?
    public var setsDone: Int
    public var setsPlanned: Int
    public var exercises: [StrengthLiveExercise]

    public init(
        workoutId: String,
        workoutName: String,
        pausedSeconds: Int = 0,
        pausedAt: String? = nil,
        lastSet: StrengthLiveSet? = nil,
        setsDone: Int,
        setsPlanned: Int,
        exercises: [StrengthLiveExercise] = []
    ) {
        self.workoutId = workoutId
        self.workoutName = workoutName
        self.pausedSeconds = pausedSeconds
        self.pausedAt = pausedAt
        self.lastSet = lastSet
        self.setsDone = setsDone
        self.setsPlanned = setsPlanned
        self.exercises = exercises
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        workoutId = try c.decode(String.self, forKey: .workoutId)
        workoutName = try c.decode(String.self, forKey: .workoutName)
        pausedSeconds = try c.decode(.pausedSeconds, or: 0)
        pausedAt = try c.decodeIfPresent(String.self, forKey: .pausedAt)
        lastSet = try c.decodeIfPresent(StrengthLiveSet.self, forKey: .lastSet)
        setsDone = try c.decode(Int.self, forKey: .setsDone)
        setsPlanned = try c.decode(Int.self, forKey: .setsPlanned)
        exercises = try c.decode(.exercises, or: [])
    }
}

public struct StrengthLiveActivity: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var startedAt: String
    public var status: String
    public var athlete: SocialUser?
    public var strength: StrengthLiveProgress?

    public init(
        id: String,
        startedAt: String,
        status: String,
        athlete: SocialUser? = nil,
        strength: StrengthLiveProgress? = nil
    ) {
        self.id = id
        self.startedAt = startedAt
        self.status = status
        self.athlete = athlete
        self.strength = strength
    }
}

public struct StrengthViewSet: Codable, Hashable, Sendable {
    public var kind: String
    public var weightKg: Double?
    public var reps: Int?
    public var durationSeconds: Int?
    public var distanceM: Double?
    public var failed: Bool
    public var maxReps: Bool
    public var records: [String]
    public var enteredUnit: String
    /// The effort logged, nil when none was or from an older server.
    public var rpe: Double?
    public var rir: Int?

    public init(
        kind: String,
        weightKg: Double? = nil,
        reps: Int? = nil,
        durationSeconds: Int? = nil,
        distanceM: Double? = nil,
        failed: Bool = false,
        maxReps: Bool = false,
        records: [String] = [],
        enteredUnit: String = "kg",
        rpe: Double? = nil,
        rir: Int? = nil
    ) {
        self.kind = kind
        self.weightKg = weightKg
        self.reps = reps
        self.durationSeconds = durationSeconds
        self.distanceM = distanceM
        self.failed = failed
        self.maxReps = maxReps
        self.records = records
        self.enteredUnit = enteredUnit
        self.rpe = rpe
        self.rir = rir
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        weightKg = try c.decodeIfPresent(Double.self, forKey: .weightKg)
        reps = try c.decodeIfPresent(Int.self, forKey: .reps)
        durationSeconds = try c.decodeIfPresent(Int.self, forKey: .durationSeconds)
        distanceM = try c.decodeIfPresent(Double.self, forKey: .distanceM)
        failed = try c.decode(.failed, or: false)
        maxReps = try c.decode(.maxReps, or: false)
        records = try c.decode(.records, or: [])
        enteredUnit = try c.decode(.enteredUnit, or: "kg")
        rpe = try c.decodeIfPresent(Double.self, forKey: .rpe)
        rir = try c.decodeIfPresent(Int.self, forKey: .rir)
    }
}

public struct StrengthViewBlock: Codable, Hashable, Sendable {
    public var exerciseId: String?
    public var exerciseName: String
    public var sets: [StrengthViewSet]
    /// Nil from a server too old to send them; the summary's lift stands in.
    public var equipment: String?
    public var barKg: Double?

    public init(
        exerciseId: String? = nil,
        exerciseName: String,
        sets: [StrengthViewSet],
        equipment: String? = nil,
        barKg: Double? = nil
    ) {
        self.exerciseId = exerciseId
        self.exerciseName = exerciseName
        self.sets = sets
        self.equipment = equipment
        self.barKg = barKg
    }
}

public struct StrengthLiveView: Codable, Hashable, Sendable {
    public var athlete: SocialUser
    public var name: String
    public var startedAt: String
    public var activityId: String?
    public var blocks: [StrengthViewBlock]

    public init(
        athlete: SocialUser,
        name: String,
        startedAt: String,
        activityId: String? = nil,
        blocks: [StrengthViewBlock]
    ) {
        self.athlete = athlete
        self.name = name
        self.startedAt = startedAt
        self.activityId = activityId
        self.blocks = blocks
    }
}

public struct StrengthWorkout: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var status: String
    public var startedAt: String
    public var pausedAt: String?
    public var pausedSeconds: Int
    public var restStartedAt: String?
    public var restEndsAt: String?
    public var activityId: String?
    public var notes: String?
    public var feeling: Int?
    public var sleep: Int?
    public var calories: Int?
    public var stress: Int?
    /// Where the workout is done; nil until a client sends it (see `needsLocation`).
    public var location: GeoPoint?
    public var revision: Int
    public var summary: StrengthSummary?
    public var blocks: [StrengthBlock]
    public var records: [StrengthRecord]

    public init(
        id: String,
        name: String,
        status: String = "finished",
        startedAt: String,
        pausedAt: String? = nil,
        pausedSeconds: Int = 0,
        restStartedAt: String? = nil,
        restEndsAt: String? = nil,
        activityId: String? = nil,
        notes: String? = nil,
        feeling: Int? = nil,
        sleep: Int? = nil,
        calories: Int? = nil,
        stress: Int? = nil,
        location: GeoPoint? = nil,
        revision: Int = 0,
        summary: StrengthSummary? = nil,
        blocks: [StrengthBlock] = [],
        records: [StrengthRecord] = []
    ) {
        self.id = id
        self.name = name
        self.status = status
        self.startedAt = startedAt
        self.pausedAt = pausedAt
        self.pausedSeconds = pausedSeconds
        self.restStartedAt = restStartedAt
        self.restEndsAt = restEndsAt
        self.activityId = activityId
        self.notes = notes
        self.feeling = feeling
        self.sleep = sleep
        self.calories = calories
        self.stress = stress
        self.location = location
        self.revision = revision
        self.summary = summary
        self.blocks = blocks
        self.records = records
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        status = try c.decode(.status, or: "finished")
        startedAt = try c.decode(String.self, forKey: .startedAt)
        pausedAt = try c.decodeIfPresent(String.self, forKey: .pausedAt)
        pausedSeconds = try c.decode(.pausedSeconds, or: 0)
        restStartedAt = try c.decodeIfPresent(String.self, forKey: .restStartedAt)
        restEndsAt = try c.decodeIfPresent(String.self, forKey: .restEndsAt)
        activityId = try c.decodeIfPresent(String.self, forKey: .activityId)
        notes = try c.decodeIfPresent(String.self, forKey: .notes)
        feeling = try c.decodeIfPresent(Int.self, forKey: .feeling)
        sleep = try c.decodeIfPresent(Int.self, forKey: .sleep)
        calories = try c.decodeIfPresent(Int.self, forKey: .calories)
        stress = try c.decodeIfPresent(Int.self, forKey: .stress)
        location = try c.decodeIfPresent(GeoPoint.self, forKey: .location)
        revision = try c.decode(.revision, or: 0)
        summary = try c.decodeIfPresent(StrengthSummary.self, forKey: .summary)
        blocks = try c.decode(.blocks, or: [])
        records = try c.decode(.records, or: [])
    }
}

public struct PreviousStrengthSet: Codable, Hashable, Sendable {
    public var kind: String
    public var weightKg: Double?
    public var enteredUnit: String
    public var reps: Int?
    public var durationSeconds: Int?
    public var distanceM: Double?
    public var rpe: Double?
    public var rir: Int?

    public init(
        kind: String,
        weightKg: Double? = nil,
        enteredUnit: String = "kg",
        reps: Int? = nil,
        durationSeconds: Int? = nil,
        distanceM: Double? = nil,
        rpe: Double? = nil,
        rir: Int? = nil
    ) {
        self.kind = kind
        self.weightKg = weightKg
        self.enteredUnit = enteredUnit
        self.reps = reps
        self.durationSeconds = durationSeconds
        self.distanceM = distanceM
        self.rpe = rpe
        self.rir = rir
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        weightKg = try c.decodeIfPresent(Double.self, forKey: .weightKg)
        enteredUnit = try c.decode(.enteredUnit, or: "kg")
        reps = try c.decodeIfPresent(Int.self, forKey: .reps)
        durationSeconds = try c.decodeIfPresent(Int.self, forKey: .durationSeconds)
        distanceM = try c.decodeIfPresent(Double.self, forKey: .distanceM)
        rpe = try c.decodeIfPresent(Double.self, forKey: .rpe)
        rir = try c.decodeIfPresent(Int.self, forKey: .rir)
    }
}

public struct PreviousStrengthSession: Codable, Hashable, Sendable {
    public var exerciseId: String
    public var sets: [PreviousStrengthSet]

    public init(exerciseId: String, sets: [PreviousStrengthSet]) {
        self.exerciseId = exerciseId
        self.sets = sets
    }
}

public struct RepsAtWeight: Codable, Hashable, Sendable {
    public var weightKg: Double
    public var reps: Int

    public init(_ weightKg: Double, _ reps: Int) {
        self.weightKg = weightKg
        self.reps = reps
    }

    public init(weightKg: Double, reps: Int) {
        self.init(weightKg, reps)
    }
}

public struct StrengthBests: Codable, Hashable, Sendable {
    public var exerciseId: String
    public var e1rm: Double?
    public var heaviestKg: Double?
    public var repsByWeight: [RepsAtWeight]

    public init(exerciseId: String, e1rm: Double? = nil, heaviestKg: Double? = nil, repsByWeight: [RepsAtWeight] = []) {
        self.exerciseId = exerciseId
        self.e1rm = e1rm
        self.heaviestKg = heaviestKg
        self.repsByWeight = repsByWeight
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        exerciseId = try c.decode(String.self, forKey: .exerciseId)
        e1rm = try c.decodeIfPresent(Double.self, forKey: .e1rm)
        heaviestKg = try c.decodeIfPresent(Double.self, forKey: .heaviestKg)
        repsByWeight = try c.decode(.repsByWeight, or: [])
    }
}

public struct StrengthContext: Codable, Hashable, Sendable {
    public var exercises: [StrengthExercise]
    public var previous: [PreviousStrengthSession]
    public var bests: [StrengthBests]
    public var preferences: StrengthPreferences

    public init(
        exercises: [StrengthExercise] = [],
        previous: [PreviousStrengthSession] = [],
        bests: [StrengthBests] = [],
        preferences: StrengthPreferences = StrengthPreferences()
    ) {
        self.exercises = exercises
        self.previous = previous
        self.bests = bests
        self.preferences = preferences
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        exercises = try c.decode(.exercises, or: [])
        previous = try c.decode(.previous, or: [])
        bests = try c.decode(.bests, or: [])
        preferences = try c.decode(.preferences, or: StrengthPreferences())
    }
}

public struct StrengthExerciseContext: Codable, Hashable, Sendable {
    public var exercise: StrengthExercise
    public var previous: PreviousStrengthSession?
    public var bests: StrengthBests

    public init(exercise: StrengthExercise, previous: PreviousStrengthSession? = nil, bests: StrengthBests) {
        self.exercise = exercise
        self.previous = previous
        self.bests = bests
    }
}

public struct StrengthDocument: Codable, Hashable, Sendable {
    public var workout: StrengthWorkout
    public var context: StrengthContext

    public init(workout: StrengthWorkout, context: StrengthContext) {
        self.workout = workout
        self.context = context
    }
}

public struct ActiveStrength: Codable, Hashable, Sendable {
    public var active: StrengthDocument?

    public init(active: StrengthDocument? = nil) {
        self.active = active
    }
}

public struct StrengthHistory: Codable, Hashable, Sendable {
    public var workouts: [StrengthWorkout]
    public var nextCursor: String?

    public init(workouts: [StrengthWorkout], nextCursor: String? = nil) {
        self.workouts = workouts
        self.nextCursor = nextCursor
    }
}

public struct StartStrength: Codable, Hashable, Sendable {
    public var id: String
    public var startedAt: String
    public var timezoneOffsetMinutes: Int
    public var routineId: String?
    public var repeatWorkoutId: String?

    public init(
        id: String,
        startedAt: String,
        timezoneOffsetMinutes: Int,
        routineId: String? = nil,
        repeatWorkoutId: String? = nil
    ) {
        self.id = id
        self.startedAt = startedAt
        self.timezoneOffsetMinutes = timezoneOffsetMinutes
        self.routineId = routineId
        self.repeatWorkoutId = repeatWorkoutId
    }
}

public struct FinishStrength: Codable, Hashable, Sendable {
    public var endedAt: String
    public var name: String
    public var notes: String?
    public var feeling: Int?
    public var sleep: Int?
    public var calories: Int?
    public var stress: Int?

    public init(
        endedAt: String,
        name: String,
        notes: String?,
        feeling: Int?,
        sleep: Int? = nil,
        calories: Int? = nil,
        stress: Int? = nil
    ) {
        self.endedAt = endedAt
        self.name = name
        self.notes = notes
        self.feeling = feeling
        self.sleep = sleep
        self.calories = calories
        self.stress = stress
    }
}

/// What the finish page asks, each 1 to 5 or nil when left alone: how the workout felt, last night's sleep,
/// calories over the last day (3 is balance) and stress in life right now (5 is relaxed).
public struct StrengthCheckIn: Hashable, Sendable {
    public var feeling: Int?
    public var sleep: Int?
    public var calories: Int?
    public var stress: Int?

    public init(feeling: Int? = nil, sleep: Int? = nil, calories: Int? = nil, stress: Int? = nil) {
        self.feeling = feeling
        self.sleep = sleep
        self.calories = calories
        self.stress = stress
    }
}

public struct StrengthOps: Codable, Hashable, Sendable {
    public var ops: [[String: JSONValue]]

    public init(ops: [[String: JSONValue]]) {
        self.ops = ops
    }
}

public struct StrengthRoutine: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var notes: String?
    public var plan: [String: JSONValue]

    public init(id: String, name: String, notes: String? = nil, plan: [String: JSONValue]) {
        self.id = id
        self.name = name
        self.notes = notes
        self.plan = plan
    }
}

public struct StrengthCatalog: Codable, Hashable, Sendable {
    public var exercises: [StrengthExercise]
    public var routines: [StrengthRoutine]
    public var history: [StrengthWorkout]
    public var contexts: [String: StrengthExerciseContext]

    public init(
        exercises: [StrengthExercise] = [],
        routines: [StrengthRoutine] = [],
        history: [StrengthWorkout] = [],
        contexts: [String: StrengthExerciseContext] = [:]
    ) {
        self.exercises = exercises
        self.routines = routines
        self.history = history
        self.contexts = contexts
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        exercises = try c.decode(.exercises, or: [])
        routines = try c.decode(.routines, or: [])
        history = try c.decode(.history, or: [])
        contexts = try c.decode(.contexts, or: [:])
    }
}

/// The cached workout and catalog of one account, as the Train tab shows them.
public struct StrengthSnapshot: Hashable, Sendable {
    public var document: StrengthDocument?
    public var catalog: StrengthCatalog

    public init(document: StrengthDocument? = nil, catalog: StrengthCatalog = StrengthCatalog()) {
        self.document = document
        self.catalog = catalog
    }
}
