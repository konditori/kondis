import Foundation

// The strength workout's offline storage, where the Android client uses Room (StrengthDao): per account the
// cached workout and catalog, and the edits made here that the server has not taken yet. Edits apply to the
// cached workout at once and wait in the queue, in order, until they are sent; a fresh copy from the server
// gets the edits still queued applied on top, so nothing typed offline is lost or shown undone.

/// The cached workout and catalog of one account.
public struct StrengthCache: Codable, Hashable, Sendable {
    public var accountKey: String
    public var document: StrengthDocument?
    public var catalog: StrengthCatalog

    public init(accountKey: String, document: StrengthDocument?, catalog: StrengthCatalog) {
        self.accountKey = accountKey
        self.document = document
        self.catalog = catalog
    }
}

/// An edit made here that the server has not acknowledged. `sequence` orders the queue (milliseconds since the
/// epoch when it was queued, kept increasing); `payload` is the op as sent, with its `opId` and `at`.
public struct PendingStrengthOp: Codable, Hashable, Sendable {
    public var accountKey: String
    public var workoutId: String
    public var opId: String
    public var sequence: Int64
    public var payload: [String: JSONValue]

    public init(accountKey: String, workoutId: String, opId: String, sequence: Int64, payload: [String: JSONValue]) {
        self.accountKey = accountKey
        self.workoutId = workoutId
        self.opId = opId
        self.sequence = sequence
        self.payload = payload
    }
}

/// Everything StrengthDao keeps, and the changes the repository makes to it in one step each. The changes are
/// plain functions of the tables, so they are tested without a file or a server.
public struct StrengthTables: Codable, Hashable, Sendable {
    public var caches: [String: StrengthCache]
    public var pendingOps: [PendingStrengthOp]

    public init(caches: [String: StrengthCache] = [:], pendingOps: [PendingStrengthOp] = []) {
        self.caches = caches
        self.pendingOps = pendingOps
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        caches = try c.decode(.caches, or: [:])
        pendingOps = try c.decode(.pendingOps, or: [])
    }

    // MARK: The DAO

    public func get(_ accountKey: String) -> StrengthCache? { caches[accountKey] }

    public mutating func save(_ cache: StrengthCache) { caches[cache.accountKey] = cache }

    /// Adds `ops`, replacing any with the same account, workout and op id.
    public mutating func enqueue(_ ops: [PendingStrengthOp]) {
        for op in ops {
            pendingOps.removeAll { $0.accountKey == op.accountKey && $0.workoutId == op.workoutId && $0.opId == op.opId }
            pendingOps.append(op)
        }
    }

    /// The workout's queued edits, oldest first.
    public func pending(_ accountKey: String, _ workoutId: String) -> [PendingStrengthOp] {
        pendingOps
            .filter { $0.accountKey == accountKey && $0.workoutId == workoutId }
            .sorted { ($0.sequence, $0.opId) < ($1.sequence, $1.opId) }
    }

    public mutating func acknowledge(_ accountKey: String, _ workoutId: String, _ opIds: [String]) {
        let acknowledged = Set(opIds)
        pendingOps.removeAll {
            $0.accountKey == accountKey && $0.workoutId == workoutId && acknowledged.contains($0.opId)
        }
    }

    public mutating func clear(_ accountKey: String, _ workoutId: String) {
        pendingOps.removeAll { $0.accountKey == accountKey && $0.workoutId == workoutId }
    }

    // MARK: The repository's changes

    /// The account's cached workout and catalog.
    public func snapshot(_ accountKey: String) -> StrengthSnapshot {
        let cache = get(accountKey)
        return StrengthSnapshot(document: cache?.document, catalog: cache?.catalog ?? StrengthCatalog())
    }

    public mutating func save(_ accountKey: String, _ snapshot: StrengthSnapshot) {
        save(StrengthCache(accountKey: accountKey, document: snapshot.document, catalog: snapshot.catalog))
    }

    /// A fresh catalog, keeping the exercise histories loaded before.
    public mutating func saveCatalog(_ accountKey: String, _ catalog: StrengthCatalog) {
        var current = snapshot(accountKey)
        var fresh = catalog
        fresh.contexts = current.catalog.contexts
        current.catalog = fresh
        save(accountKey, current)
    }

    /// Queues `ops` on the cached workout, and applies them to it, when it is still `workoutId`.
    public mutating func edit(
        _ accountKey: String,
        _ workoutId: String,
        _ ops: [[String: JSONValue]],
        now: Date = Date()
    ) {
        let current = snapshot(accountKey)
        if current.document?.workout.id == workoutId { enqueue(accountKey, current, ops, now: now) }
    }

    /// Stamps each of `ops` with an op id and the time it was made, queues them after the edits already queued,
    /// and saves `snapshot` with them applied.
    public mutating func enqueue(
        _ accountKey: String,
        _ snapshot: StrengthSnapshot,
        _ ops: [[String: JSONValue]],
        now: Date = Date()
    ) {
        guard var document = snapshot.document else { return }
        let id = document.workout.id
        let queuedAt = pending(accountKey, id).last?.sequence ?? 0
        let firstTime = max(strengthEpochMillis(now), queuedAt + 1)
        let entries = ops.enumerated().map { index, edit in
            let sequence = firstTime + Int64(index)
            let opId = strengthId()
            var op = edit
            op["opId"] = .string(opId)
            op["at"] = .string(strengthInstantString(millis: sequence))
            return PendingStrengthOp(accountKey: accountKey, workoutId: id, opId: opId, sequence: sequence, payload: op)
        }
        document.workout = entries.reduce(document.workout) { applyStrengthOp($0, $1.payload) }
        enqueue(entries)
        var next = snapshot
        next.document = document
        save(accountKey, next)
    }

    /// Takes the server's copy of the active workout, or nil when there is none: a different workout's queue is
    /// dropped, the edits still queued for this one are applied on top, and the exercises added here keep their
    /// history.
    public mutating func merge(_ accountKey: String, _ fresh: StrengthDocument?) {
        var current = snapshot(accountKey)
        if let previousId = current.document?.workout.id, previousId != fresh?.workout.id {
            clear(accountKey, previousId)
        }
        current.document = fresh.map { document in
            var merged = document
            merged.workout = pending(accountKey, document.workout.id)
                .reduce(document.workout) { applyStrengthOp($0, $1.payload) }
            let extra = current.document?.context
            merged.context.exercises = (document.context.exercises + (extra?.exercises ?? [])).distinct(by: \.id)
            merged.context.previous = (document.context.previous + (extra?.previous ?? [])).distinct(by: \.exerciseId)
            merged.context.bests = (document.context.bests + (extra?.bests ?? [])).distinct(by: \.exerciseId)
            return merged
        }
        save(accountKey, current)
    }

    /// Adds exercise `exerciseId` to the cached workout when it is still `workoutId`: a new block after the others
    /// with the sets of the exercise's last session when `copy` is true, else one empty set in `unit`.
    /// `exerciseContext` is the exercise's history from the server, nil when it could not be loaded. False when
    /// the workout or the exercise is gone.
    @discardableResult
    public mutating func addExercise(
        _ accountKey: String,
        workoutId: String,
        exerciseId id: String,
        copy: Bool,
        exerciseContext: StrengthExerciseContext?,
        fallbackUnit: String,
        now: Date = Date()
    ) -> Bool {
        var current = snapshot(accountKey)
        guard var document = current.document, document.workout.id == workoutId,
              let exercise = exerciseContext?.exercise ?? current.catalog.exercises.first(where: { $0.id == id })
        else { return false }
        let block = StrengthBlock(
            id: strengthId(),
            exerciseId: id,
            position: (document.workout.blocks.map(\.position).max() ?? 0.0) + 1
        )
        let previous = exerciseContext?.previous ?? document.context.previous.first { $0.exerciseId == id }
        // Last time's effort is the effort to aim for, so it comes as a target, not as a logged RPE.
        let copied = (copy ? previous?.sets ?? [] : []).enumerated().map { index, set in
            StrengthSet(
                id: strengthId(), position: Double(index) + 1.0, kind: set.kind, weightKg: set.weightKg,
                enteredUnit: set.enteredUnit, reps: set.reps, durationSeconds: set.durationSeconds,
                distanceM: set.distanceM, targetRpe: targetRpe(rpe: set.rpe, rir: set.rir)
            )
        }
        let unit = workoutUnit(document.workout, fallbackUnit)
        let sets = copied.isEmpty ? [StrengthSet(id: strengthId(), position: 1.0, enteredUnit: unit)] : copied
        if let exerciseContext { current.catalog.contexts[id] = exerciseContext }
        document.context.exercises = (document.context.exercises + [exercise]).distinct(by: \.id)
        document.context.previous = (document.context.previous + [previous].compactMap { $0 }).distinct(by: \.exerciseId)
        document.context.bests = (document.context.bests + [exerciseContext?.bests].compactMap { $0 })
            .distinct(by: \.exerciseId)
        current.document = document
        enqueue(accountKey, current, [blockUpsert(block)] + sets.map { setUpsert(block.id, $0) }, now: now)
        return true
    }

    /// Queues `location` as where the cached workout `workoutId` is done, when it still needs one (see
    /// `needsLocation`). Checked and queued in one step, so two fixes arriving together send one place.
    @discardableResult
    public mutating func locate(
        _ accountKey: String,
        _ workoutId: String,
        _ location: GeoPoint,
        sent: Set<String> = [],
        now: Date = Date()
    ) -> Bool {
        let current = snapshot(accountKey)
        guard needsLocation(current.document?.workout, workoutId, sent: sent) else { return false }
        enqueue(accountKey, current, [locationEdit(location)], now: now)
        return true
    }

    /// The workout `id` was finished on the server: its queue goes, and `finished` leads the history.
    public mutating func finished(_ accountKey: String, _ id: String, _ finished: StrengthDocument) {
        let current = snapshot(accountKey)
        clear(accountKey, id)
        var catalog = current.catalog
        catalog.history = ([finished.workout] + current.catalog.history).distinct(by: \.id)
        save(accountKey, StrengthSnapshot(document: nil, catalog: catalog))
    }

    /// The workout `id` was discarded on the server.
    public mutating func discarded(_ accountKey: String, _ id: String) {
        clear(accountKey, id)
        var current = snapshot(accountKey)
        if current.document?.workout.id == id {
            current.document = nil
            save(accountKey, current)
        }
    }

    /// Changes the cached workout's preferences; the answer is what they were, or nil with no workout.
    @discardableResult
    public mutating func updatePreferences(
        _ accountKey: String,
        _ change: (StrengthPreferences) -> StrengthPreferences
    ) -> StrengthPreferences? {
        var current = snapshot(accountKey)
        guard var document = current.document else { return nil }
        let before = document.context.preferences
        document.context.preferences = change(before)
        current.document = document
        save(accountKey, current)
        return before
    }
}

/// StrengthTables in a JSON file. Each change runs as one step on the tables in memory and is then written,
/// in order, so a change is never lost behind a later one, and every observer of the account sees the result.
public actor StrengthDao {
    private let store: JSONFileStore<StrengthTables>
    private var tables: StrengthTables?
    private var lastWrite: Task<Void, Error>?
    private var observers: [UUID: Observer] = [:]

    private struct Observer {
        var accountKey: String
        var continuation: AsyncStream<StrengthSnapshot>.Continuation
        var last: StrengthSnapshot?
    }

    public init(store: JSONFileStore<StrengthTables> = JSONFileStore(name: "strength")) {
        self.store = store
    }

    /// Runs `change` on the tables as one step and saves the result.
    @discardableResult
    public func transaction<T: Sendable>(_ change: @Sendable (inout StrengthTables) throws -> T) async throws -> T {
        var current = await loaded()
        let result = try change(&current)
        tables = current
        notify()
        try await write(current)
        return result
    }

    /// Reads the tables without changing them.
    public func read<T: Sendable>(_ body: @Sendable (StrengthTables) -> T) async -> T {
        body(await loaded())
    }

    public func get(_ accountKey: String) async -> StrengthCache? { await loaded().get(accountKey) }

    public func pending(_ accountKey: String, _ workoutId: String) async -> [PendingStrengthOp] {
        await loaded().pending(accountKey, workoutId)
    }

    public func snapshot(_ accountKey: String) async -> StrengthSnapshot { await loaded().snapshot(accountKey) }

    public func acknowledge(_ accountKey: String, _ workoutId: String, _ opIds: [String]) async throws {
        try await transaction { $0.acknowledge(accountKey, workoutId, opIds) }
    }

    public func clear(_ accountKey: String, _ workoutId: String) async throws {
        try await transaction { $0.clear(accountKey, workoutId) }
    }

    /// The account's snapshot now and after every change to it.
    public nonisolated func observe(_ accountKey: String) -> AsyncStream<StrengthSnapshot> {
        let (stream, continuation) = AsyncStream.makeStream(
            of: StrengthSnapshot.self,
            bufferingPolicy: .bufferingNewest(1)
        )
        let id = UUID()
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeObserver(id) }
        }
        Task { await self.addObserver(id, accountKey, continuation) }
        return stream
    }

    private func addObserver(
        _ id: UUID,
        _ accountKey: String,
        _ continuation: AsyncStream<StrengthSnapshot>.Continuation
    ) async {
        let snapshot = await loaded().snapshot(accountKey)
        observers[id] = Observer(accountKey: accountKey, continuation: continuation, last: snapshot)
        continuation.yield(snapshot)
    }

    private func removeObserver(_ id: UUID) {
        observers[id] = nil
    }

    private func notify() {
        guard let tables else { return }
        for (id, observer) in observers {
            let snapshot = tables.snapshot(observer.accountKey)
            guard snapshot != observer.last else { continue }
            observers[id]?.last = snapshot
            observer.continuation.yield(snapshot)
        }
    }

    private func loaded() async -> StrengthTables {
        if let tables { return tables }
        let stored = await store.load() ?? StrengthTables()
        // Another step may have loaded and changed the tables while this one waited for the file.
        if let tables { return tables }
        tables = stored
        return stored
    }

    /// Writes `value` after the writes before it, so the file always ends with the latest tables.
    private func write(_ value: StrengthTables) async throws {
        let previous = lastWrite
        let store = store
        let next = Task {
            _ = await previous?.result
            try await store.save(value)
        }
        lastWrite = next
        try await next.value
    }
}

private extension Array {
    /// The elements with the first of each `key` kept, in order, as Kotlin's distinctBy.
    func distinct<Key: Hashable>(by key: (Element) -> Key) -> [Element] {
        var seen = Set<Key>()
        return filter { seen.insert(key($0)).inserted }
    }
}

func strengthEpochMillis(_ date: Date) -> Int64 {
    Int64((date.timeIntervalSince1970 * 1000).rounded(.down))
}

/// An instant as java.time.Instant writes one, with milliseconds: "2026-12-06T09:30:00.123Z".
func strengthInstantString(millis: Int64) -> String {
    let seconds = millis >= 0 ? millis / 1000 : (millis - 999) / 1000
    let fraction = millis - seconds * 1000
    let whole = KondisDate.string(from: Date(timeIntervalSince1970: TimeInterval(seconds)))
    // KondisDate writes ".000Z" for a whole second; put the exact milliseconds in its place.
    let digits = String(fraction + 1000).dropFirst()
    return whole.hasSuffix(".000Z") ? String(whole.dropLast(5)) + ".\(digits)Z" : whole
}
