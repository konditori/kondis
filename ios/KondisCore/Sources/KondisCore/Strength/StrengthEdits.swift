import Foundation

// The edits a workout takes, as the ops `POST strength/workouts/{id}/ops` accepts, and how each changes the
// cached workout. Ops carry every field of what they upsert, nulls included, so a value cleared here (a set
// checked off and then unchecked) is cleared on the server too.

public func strengthId() -> String { UUID().uuidString.lowercased() }

public func blockUpsert(_ block: StrengthBlock) -> [String: JSONValue] {
    var op = block.opFields
    op["type"] = "block.upsert"
    return op
}

public func setUpsert(_ blockId: String, _ set: StrengthSet) -> [String: JSONValue] {
    var op = set.opFields
    op["type"] = "set.upsert"
    op["blockId"] = .string(blockId)
    return op
}

extension StrengthSet {
    /// The set checked off at `at`. Empty values take the set's targets, which are what the lifter sees.
    public func completed(at: String) -> StrengthSet {
        var done = self
        done.completedAt = at
        done.weightKg = weightKg ?? targetWeightKg
        done.reps = reps ?? targetReps
        return done
    }
}

/// Checks off every set of `blocks` that is still open.
public func completeOpenSetOps(_ blocks: [StrengthBlock], at: String) -> [[String: JSONValue]] {
    blocks.flatMap { block in
        block.sets.filter { $0.completedAt == nil }.map { setUpsert(block.id, $0.completed(at: at)) }
    }
}

/// Puts the sets of `blocks` that were open back as they were, after `completeOpenSetOps` checked them off.
public func reopenSetOps(_ blocks: [StrengthBlock]) -> [[String: JSONValue]] {
    blocks.flatMap { block in
        block.sets.filter { $0.completedAt == nil }.map { setUpsert(block.id, $0) }
    }
}

public func removeStrengthItem(_ type: String, _ id: String) -> [String: JSONValue] {
    ["type": .string(type), "id": .string(id)]
}

/// Starts a rest of `seconds` at `now`, or stops the one that runs when `seconds` is not positive.
public func restEdit(_ seconds: Int, now: Date = Date()) -> [String: JSONValue] {
    let rest: JSONValue = seconds <= 0 ? .null : [
        "startedAt": .string(KondisDate.string(from: now)),
        "endsAt": .string(KondisDate.string(from: now.addingTimeInterval(TimeInterval(seconds)))),
    ]
    return ["type": "workout.update", "rest": rest]
}

extension StrengthWorkout {
    /// The set as it is now, with only `field` as entered in `typed`, and its block. A copy taken when the keypad
    /// opened may miss a value saved or a set checked off since. Nil when the set is gone.
    public func withEntry(_ typed: StrengthSet, field: String) -> (block: StrengthBlock, set: StrengthSet)? {
        for block in blocks {
            guard var set = block.sets.first(where: { $0.id == typed.id }) else { continue }
            switch field {
            case "weight":
                set.weightKg = typed.weightKg
                set.enteredUnit = typed.enteredUnit
            case "reps": set.reps = typed.reps
            case "duration": set.durationSeconds = typed.durationSeconds
            default: set.distanceM = typed.distanceM
            }
            return (block, set)
        }
        return nil
    }
}

/// Pauses the workout's clock, or starts it again.
public func pauseEdit(_ paused: Bool) -> [String: JSONValue] {
    ["type": "workout.update", "paused": .bool(paused)]
}

/// Sets where the workout is done; nil clears it.
public func locationEdit(_ location: GeoPoint?) -> [String: JSONValue] {
    let value: JSONValue = location.map { ["latitude": .number($0.latitude), "longitude": .number($0.longitude)] } ?? .null
    return ["type": "workout.update", "location": value]
}

/// Whether the active workout `workoutId` still wants where it is done: it is the cached one, it has no place
/// yet and none was sent for it already. A queued location edit counts as a place, since the cached workout
/// shows the queued edits applied, so a place is sent once and never again.
public func needsLocation(_ workout: StrengthWorkout?, _ workoutId: String, sent: Set<String> = []) -> Bool {
    guard let workout else { return false }
    return workout.id == workoutId && workout.status == "active" && workout.location == nil && !sent.contains(workoutId)
}

public func applyStrengthOp(_ workout: StrengthWorkout, _ op: [String: JSONValue]) -> StrengthWorkout {
    let id = op["id"]?.stringValue
    var result = workout
    switch op["type"]?.stringValue {
    case "block.upsert":
        guard var block = StrengthBlock(opFields: op) else { return workout }
        block.sets = workout.blocks.first { $0.id == block.id }?.sets ?? []
        result.blocks = (workout.blocks.filter { $0.id != block.id } + [block]).sorted { $0.position < $1.position }
    case "block.delete":
        result.blocks = workout.blocks.filter { $0.id != id }
    case "set.upsert":
        guard let set = StrengthSet(opFields: op), let blockId = op["blockId"]?.stringValue else { return workout }
        result.blocks = workout.blocks.map { block in
            guard block.id == blockId else { return block }
            var changed = block
            changed.sets = (block.sets.filter { $0.id != id } + [set]).sorted { $0.position < $1.position }
            return changed
        }
    case "set.delete":
        result.blocks = workout.blocks.map { block in
            var changed = block
            changed.sets = block.sets.filter { $0.id != id }
            return changed
        }
    case "workout.update":
        if let name = op["name"]?.stringValue { result.name = name }
        if let notes = op["notes"] { result.notes = notes.stringValue }
        if let paused = op["paused"]?.boolValue, let at = op["at"]?.stringValue {
            if paused {
                if workout.pausedAt == nil { result.pausedAt = at }
            } else if let pausedAt = workout.pausedAt {
                var seconds = 0
                if let from = KondisDate.parse(pausedAt), let to = KondisDate.parse(at) {
                    seconds = max(strengthWholeSeconds(to.timeIntervalSince(from)), 0)
                }
                result.pausedAt = nil
                result.pausedSeconds = workout.pausedSeconds + seconds
            }
        }
        if let rest = op["rest"] {
            result.restStartedAt = rest["startedAt"]?.stringValue
            result.restEndsAt = rest["endsAt"]?.stringValue
        }
        if let location = op["location"] {
            if let latitude = location["latitude"]?.doubleValue, let longitude = location["longitude"]?.doubleValue {
                result.location = GeoPoint(latitude: latitude, longitude: longitude)
            } else {
                result.location = nil
            }
        }
    default:
        return workout
    }
    return result
}

/// The upserts that swap `set` with its neighbour in `block`, one place earlier when `up` is true. Empty when
/// `set` is already first or last.
public func moveSetOps(_ block: StrengthBlock, _ set: StrengthSet, up: Bool) -> [[String: JSONValue]] {
    let sets = block.sets.sorted { $0.position < $1.position }
    guard let index = sets.firstIndex(where: { $0.id == set.id }) else { return [] }
    let otherIndex = up ? index - 1 : index + 1
    guard sets.indices.contains(otherIndex) else { return [] }
    var moved = sets[index]
    var other = sets[otherIndex]
    moved.position = sets[otherIndex].position
    other.position = sets[index].position
    return [setUpsert(block.id, moved), setUpsert(block.id, other)]
}

/// The upserts that swap `block` with the exercise before it, or after it when `up` is false.
public func moveBlockOps(_ blocks: [StrengthBlock], _ block: StrengthBlock, up: Bool) -> [[String: JSONValue]] {
    let sorted = blocks.sorted { $0.position < $1.position }
    guard let index = sorted.firstIndex(where: { $0.id == block.id }) else { return [] }
    let otherIndex = up ? index - 1 : index + 1
    guard sorted.indices.contains(otherIndex) else { return [] }
    var moved = sorted[index]
    var other = sorted[otherIndex]
    moved.position = sorted[otherIndex].position
    other.position = sorted[index].position
    return [blockUpsert(moved), blockUpsert(other)]
}

// MARK: - Op fields

private func optional(_ value: String?) -> JSONValue { value.map(JSONValue.string) ?? .null }
private func optional(_ value: Double?) -> JSONValue { value.map(JSONValue.number) ?? .null }
private func optional(_ value: Int?) -> JSONValue { value.map { .number(Double($0)) } ?? .null }

private extension JSONValue {
    var intValue: Int? {
        guard case let .number(value) = self, value.isFinite else { return nil }
        return Int(exactly: value.rounded())
    }
}

extension StrengthSet {
    /// Every field, nulls included, as a `set.upsert` carries them. The target RPE goes only when there is
    /// one: left out, the server keeps what it has, so a set cached before targets had an RPE keeps it.
    var opFields: [String: JSONValue] {
        var fields: [String: JSONValue] = [
            "id": .string(id),
            "position": .number(position),
            "kind": .string(kind),
            "weightKg": optional(weightKg),
            "enteredUnit": .string(enteredUnit),
            "reps": optional(reps),
            "durationSeconds": optional(durationSeconds),
            "distanceM": optional(distanceM),
            "rpe": optional(rpe),
            "rir": optional(rir),
            "failed": .bool(failed),
            "maxReps": .bool(maxReps),
            "note": optional(note),
            "completedAt": optional(completedAt),
            "targetWeightKg": optional(targetWeightKg),
            "targetReps": optional(targetReps),
        ]
        if let targetRpe { fields["targetRpe"] = .number(targetRpe) }
        return fields
    }

    /// The set an upsert carries, its missing fields at their defaults; nil without an id and a position.
    init?(opFields op: [String: JSONValue]) {
        guard let id = op["id"]?.stringValue, let position = op["position"]?.doubleValue else { return nil }
        self.init(
            id: id,
            position: position,
            kind: op["kind"]?.stringValue ?? "working",
            weightKg: op["weightKg"]?.doubleValue,
            enteredUnit: op["enteredUnit"]?.stringValue ?? "kg",
            reps: op["reps"]?.intValue,
            durationSeconds: op["durationSeconds"]?.intValue,
            distanceM: op["distanceM"]?.doubleValue,
            rpe: op["rpe"]?.doubleValue,
            rir: op["rir"]?.intValue,
            failed: op["failed"]?.boolValue ?? false,
            maxReps: op["maxReps"]?.boolValue ?? false,
            note: op["note"]?.stringValue,
            completedAt: op["completedAt"]?.stringValue,
            targetWeightKg: op["targetWeightKg"]?.doubleValue,
            targetReps: op["targetReps"]?.intValue,
            targetRpe: op["targetRpe"]?.doubleValue
        )
    }
}

extension StrengthBlock {
    /// The block's own fields, never its sets, as a `block.upsert` carries them.
    var opFields: [String: JSONValue] {
        [
            "id": .string(id),
            "exerciseId": .string(exerciseId),
            "position": .number(position),
            "supersetKey": optional(supersetKey),
            "restSeconds": optional(restSeconds),
            "note": optional(note),
        ]
    }

    init?(opFields op: [String: JSONValue]) {
        guard let id = op["id"]?.stringValue, let exerciseId = op["exerciseId"]?.stringValue,
              let position = op["position"]?.doubleValue
        else { return nil }
        self.init(
            id: id,
            exerciseId: exerciseId,
            position: position,
            supersetKey: op["supersetKey"]?.stringValue,
            restSeconds: op["restSeconds"]?.intValue,
            note: op["note"]?.stringValue
        )
    }
}
