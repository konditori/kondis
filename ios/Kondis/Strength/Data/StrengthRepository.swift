import Foundation
import KondisCore

/// The signed-in account's strength workout, offline first: an edit applies to the cached workout at once and
/// waits in a queue (StrengthDao) until it reaches the server, so a gym with no signal loses nothing. Starting,
/// finishing and discarding need the server; they send the queue first, so the server finishes the workout
/// the lifter sees.
final class StrengthRepository {
    static let shared = StrengthRepository()

    let dao: StrengthDao
    private let notifications: StrengthNotifications
    private let sync = StrengthMutex()
    private let gymSaves = StrengthMutex()
    private static let impatient = URLSessionTransport(resourceTimeout: 5)

    init(dao: StrengthDao = StrengthDao(), notifications: StrengthNotifications = .shared) {
        self.dao = dao
        self.notifications = notifications
    }

    /// The account's cached workout and catalog, now and after every change.
    func observe(_ account: String) -> AsyncStream<StrengthSnapshot> { dao.observe(account) }

    /// Workouts people show live, for the feed.
    func liveActivities() async throws -> [StrengthLiveActivity] {
        try await signedIn().api.liveStrengthActivities().filter { $0.strength != nil }
    }

    func liveWorkout(id: String) async throws -> StrengthLiveView {
        try await signedIn().api.liveStrengthWorkout(id: id)
    }

    func refreshCatalog() async throws {
        let (account, api) = try await signedIn()
        async let exercises = api.strengthExercises()
        async let routines = api.strengthRoutines()
        async let history = api.strengthHistory()
        let catalog = try await StrengthCatalog(exercises: exercises, routines: routines, history: history.workouts)
        try await dao.transaction { $0.saveCatalog(account, catalog) }
    }

    /// Reads the active workout from the server. After an `event`, only if it brings news: the event about this
    /// phone's own edit waits here until the edit's answer is cached, and then says nothing new.
    func refreshActive(after event: StrengthRealtimeEvent? = nil) async throws {
        try await sync.withLock {
            let (account, api) = try await signedIn()
            if let event, await !event.isNews(for: dao.snapshot(account).document?.workout) { return }
            let fresh = try await api.activeStrength().active
            try await dao.transaction { $0.merge(account, fresh) }
            await updateNotification(account)
        }
    }

    /// Starts a workout, empty or from a routine or a past workout. When one is already active (started on
    /// another device, say), that one opens instead.
    func start(routineId: String? = nil, repeatWorkoutId: String? = nil) async throws {
        try await sync.withLock {
            let (account, api) = try await signedIn()
            let now = Date()
            let input = StartStrength(
                id: strengthId(),
                startedAt: KondisDate.string(from: now),
                timezoneOffsetMinutes: TimeZone.current.secondsFromGMT(for: now) / 60,
                routineId: routineId,
                repeatWorkoutId: repeatWorkoutId
            )
            let document: StrengthDocument
            do {
                document = try await api.startStrength(input)
            } catch let error as HTTPError where error.status == 409 {
                guard let active = try await api.activeStrength().active else { throw error }
                document = active
            }
            try await dao.transaction { $0.merge(account, document) }
            await updateNotification(account)
        }
    }

    /// Adds an exercise to the active workout at once, with its last session's sets when `copy` is true, as far as this
    /// phone knows them. Another session may have followed, so the server is asked each time, and its answer corrects
    /// the sets nobody has touched by then.
    func addExercise(id: String, copy: Bool) async throws {
        let account = try signedInAccount()
        guard let workoutId = await dao.snapshot(account).document?.workout.id else { return }
        let fallbackUnit = AppModel.shared.units.weightUnit
        let added = try await dao.transaction {
            $0.addExercise(account, workoutId: workoutId, exerciseId: id, copy: copy, fallbackUnit: fallbackUnit)
        }
        await updateNotification(account)
        requestSync()
        if let added { Task { await loadHistory(account, added) } }
    }

    /// Asks the server for the history of an exercise that was just added. Runs on its own: a gym with no signal leaves
    /// the exercise as it was added.
    private func loadHistory(_ account: String, _ added: AddedStrengthExercise) async {
        do {
            let api = try await AppModel.shared.api()
            guard AppModel.shared.settings.accountKey == account else { return }
            // Sets may change on the screen for a few seconds only, but empty ones can wait for the answer.
            let asking = try !added.knowsLastSession ? api : KondisAPI(
                root: api.root,
                accessToken: api.accessToken,
                externalAccessToken: api.externalAccessToken,
                transport: Self.impatient
            )
            let history = try await asking.strengthExerciseContext(id: added.block.exerciseId)
            if try await dao.transaction({ $0.correct(account, added, with: history) }) { requestSync() }
        } catch {
            logFailure("Could not load the exercise's history; it stays as added", error)
        }
    }

    /// Applies `ops` to the cached workout `workoutId` and queues them for the server.
    func edit(_ workoutId: String, _ ops: [[String: JSONValue]]) async throws {
        let account = try signedInAccount()
        try await dao.transaction { $0.edit(account, workoutId, ops) }
        await updateNotification(account)
        requestSync()
    }

    /// Queues `location` as where the cached workout `workoutId` is done, unless it already has a place (one
    /// still queued counts) or `sent` names it. True when it was queued.
    @discardableResult
    func locate(_ workoutId: String, _ location: GeoPoint, sent: Set<String>) async throws -> Bool {
        let account = try signedInAccount()
        let queued = try await dao.transaction { $0.locate(account, workoutId, location, sent: sent) }
        if queued { requestSync() }
        return queued
    }

    func finish(id: String, _ input: FinishStrength) async throws -> StrengthDocument {
        try await sync.withLock {
            let (account, api) = try await signedIn()
            try await sendPending(api, account, id)
            let finished = try await api.finishStrength(id: id, input)
            try await dao.transaction { $0.finished(account, id, finished) }
            await updateNotification(account)
            return finished
        }
    }

    func discard(id: String) async throws {
        try await sync.withLock {
            let (account, api) = try await signedIn()
            try await api.discardStrength(id: id)
            try await dao.transaction { $0.discarded(account, id) }
            await updateNotification(account)
        }
    }

    /// Turns the rest timer on or off, on the server and then on the cached workout.
    func setRestTimer(_ on: Bool) async throws {
        let (account, api) = try await signedIn()
        let saved = try await api.updateStrengthPreferences(["restTimer": .bool(on)])
        try await dao.transaction { $0.updatePreferences(account) { _ in saved } }
    }

    /// Saves the lifter's gyms. The cached workout takes them at once, so the calculator answers without waiting;
    /// the server's answer then replaces them, or, when the save fails, the gyms from before come back.
    func saveGyms(_ gyms: [Gym]) async throws {
        try await gymSaves.withLock {
            let (account, api) = try await signedIn()
            let before = try await dao.transaction { tables in
                tables.updatePreferences(account) { preferences in
                    var changed = preferences
                    changed.gyms = gyms
                    return changed
                }
            }
            guard let before else { return }
            do {
                let saved = try await api.updateStrengthPreferences(gymsChange(gyms))
                try await dao.transaction { $0.updatePreferences(account) { _ in saved } }
            } catch {
                if isCancellation(error) { throw error }
                let restored = before.gyms
                _ = try? await dao.transaction { tables in
                    tables.updatePreferences(account) { preferences in
                        var changed = preferences
                        changed.gyms = restored
                        return changed
                    }
                }
                throw error
            }
        }
    }

    /// Whether an edit of the active workout still has to reach the server.
    func hasUnsent() async -> Bool {
        guard let account = AppModel.shared.settings.accountKey,
              let id = await dao.snapshot(account).document?.workout.id else { return false }
        return await !dao.pending(account, id).isEmpty
    }

    /// Sends the active workout's queued edits, then takes the server's copy. When the server no longer has
    /// that workout active (finished or discarded elsewhere), its copy of the active workout replaces it.
    func syncPending() async throws {
        try await sync.withLock {
            let settings = AppModel.shared.settings
            guard let account = settings.accountKey, settings.accessToken != nil,
                  let id = await dao.snapshot(account).document?.workout.id else { return }
            let api = try await AppModel.shared.api()
            do {
                try await sendPending(api, account, id)
            } catch let error as HTTPError where error.status == 404 || error.status == 409 {
                let current = try await api.activeStrength().active
                if current?.workout.id == id { throw error }
                try await dao.transaction { $0.merge(account, current) }
                await updateNotification(account)
                return
            }
            let document = try await api.strengthWorkout(id: id)
            let active = document.workout.status == "active" ? document : nil
            try await dao.transaction { $0.merge(account, active) }
            await updateNotification(account)
        }
    }

    /// A rest notification's action: thirty seconds more, or the rest stopped. Only while the rest it was
    /// posted for still runs on the cached workout.
    func handleRestNotification(id: String, end: String, action: String) async {
        let settings = AppModel.shared.settings
        guard settings.accessToken != nil, let account = settings.accountKey,
              let workout = await dao.snapshot(account).document?.workout,
              workout.id == id, workout.restEndsAt == end, workout.pausedAt == nil,
              let endsAt = KondisDate.parse(end)
        else { return }
        let remaining = Int(endsAt.timeIntervalSinceNow.rounded(.down))
        do {
            switch action {
            case StrengthNotifications.ADD_REST: try await edit(id, [restEdit(min(max(remaining + 30, 0), 3600))])
            case StrengthNotifications.SKIP_REST: try await edit(id, [restEdit(0)])
            default: break
            }
        } catch {
            logFailure("Could not change the rest from its notification", error)
        }
    }

    /// The posted notifications follow the cached workout: rest end and idle reminder rescheduled, or all of
    /// them gone with no workout.
    private func updateNotification(_ account: String) async {
        notifications.update(await dao.snapshot(account).document?.workout)
    }

    private func sendPending(_ api: KondisAPI, _ account: String, _ id: String) async throws {
        while true {
            let batch = Array(await dao.pending(account, id).prefix(50))
            if batch.isEmpty { return }
            try await api.applyStrengthOps(id: id, StrengthOps(ops: batch.map(\.payload)))
            try await dao.acknowledge(account, id, batch.map(\.opId))
        }
    }

    private func signedInAccount() throws -> String {
        let settings = AppModel.shared.settings
        guard let account = settings.accountKey, settings.accessToken != nil else {
            throw KondisError("Sign in to log strength workouts")
        }
        return account
    }

    private func signedIn() async throws -> (account: String, api: KondisAPI) {
        let account = try signedInAccount()
        return (account, try await AppModel.shared.api())
    }

    /// Sends the queue as soon as the network allows: now, and as a background task if this attempt fails.
    private func requestSync() {
        BackgroundSync.schedule()
        Task { await StrengthSync.syncPending() }
    }
}

/// One caller at a time through `withLock`, the rest waiting in turn: the Android client's Mutex. Starting,
/// syncing and finishing must not interleave, or a finish could overtake the edits before it.
final class StrengthMutex {
    private var locked = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func withLock<T>(_ body: () async throws -> T) async rethrows -> T {
        if locked {
            await withCheckedContinuation { waiters.append($0) }
        } else {
            locked = true
        }
        defer {
            if waiters.isEmpty { locked = false } else { waiters.removeFirst().resume() }
        }
        return try await body()
    }
}
