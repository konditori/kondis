import Foundation

/// A finished recording saved on this device and waiting to reach the server: the Android client's
/// QueuedWorkoutEntity, plus what the feed needs to list it.
public struct QueuedRecording: Codable, Hashable, Identifiable, Sendable {
    /// "local-<uuid>", the Android client's id for a workout the server has not seen yet.
    public var localActivityId: String
    /// The signed-in account it belongs to (`server|accountId`), so another account never uploads it.
    public var accountKey: String
    /// The GPX file's name in the queue's directory. Never a full path: an app update moves the container.
    public var gpxFileName: String
    public var title: String
    public var sport: String
    public var startedAt: String
    public var distanceMeters: Double
    public var elapsedSeconds: Int64
    /// The file reached the server; what remains is finding the activity it became.
    public var uploadStarted: Bool
    /// The server's id for the file it got, or nil when an older app or server took part.
    public var uploadId: String?
    /// Why the server refused the file or could not import it, as it said at the last try that reached it.
    public var refusal: String?

    public var id: String { localActivityId }

    /// The [localActivityId] for [recording], the same each time it is saved. The app can be killed after a save and
    /// before it is noted, and then shows the review again: the server knows by this id that it is one activity.
    public static func localActivityId(of recording: RecordingState) -> String {
        "local-\(recording.liveSessionId ?? UUID().uuidString.lowercased())"
    }

    public init(
        localActivityId: String = "local-\(UUID().uuidString.lowercased())",
        accountKey: String,
        gpxFileName: String,
        title: String,
        sport: String,
        startedAt: String,
        distanceMeters: Double = 0,
        elapsedSeconds: Int64 = 0,
        uploadStarted: Bool = false
    ) {
        self.localActivityId = localActivityId
        self.accountKey = accountKey
        self.gpxFileName = gpxFileName
        self.title = title
        self.sport = sport
        self.startedAt = startedAt
        self.distanceMeters = distanceMeters
        self.elapsedSeconds = elapsedSeconds
        self.uploadStarted = uploadStarted
    }
}

/// Finished recordings stored before any network request, so none is lost while offline, and uploaded in
/// the order they were recorded. A failure leaves the rest queued for the next try (the app retries when it
/// becomes active, when the network returns and from a background task).
///
/// The upload answer carries no activity id, because the server parses the file in the background. When all are
/// sent, the queue asks for each upload until it has one, as the Android client does, and remembers the id for the
/// record screen. For a file without an upload id it looks for the new activity among the latest ones (same start
/// within two minutes, with the recording's title or none) and names it, before it sends the next.
/// Some never show up: the import failed, or the activity was deleted or renamed first. Those stay queued, and
/// are looked for after the new recordings, without waiting for them again.
public actor RecordingUploadQueue {
    /// Where the GPX files live.
    public nonisolated let directory: URL
    /// How far (seconds) the start of the activity may be from the start of the recording.
    private static let matchWindow: TimeInterval = 120
    private static let firstPageSize = 5
    private static let fullPageSize = 50
    private let store: JSONFileStore<[QueuedRecording]>
    private let matchAttempts: Int
    private let matchDelay: Duration
    private let onFailure: @Sendable (String, Error) -> Void
    private var running: Task<Bool, Never>?
    private var uploaded: [String: String] = [:]
    /// The recordings whose activity did not show up in all [matchAttempts] since the app started.
    private var waitedFor: Set<String> = []

    public init(
        directory: URL,
        store: JSONFileStore<[QueuedRecording]>,
        matchAttempts: Int = 20,
        matchDelay: Duration = .seconds(1),
        onFailure: @escaping @Sendable (String, Error) -> Void = { _, _ in }
    ) {
        self.directory = directory
        self.store = store
        self.matchAttempts = matchAttempts
        self.matchDelay = matchDelay
        self.onFailure = onFailure
    }

    /// The queue in Application Support: `Kondis/recordings/*.gpx` and `Kondis/recording-queue.json`.
    public init(onFailure: @escaping @Sendable (String, Error) -> Void = { _, _ in }) {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory())
        self.init(
            directory: base.appendingPathComponent("Kondis", isDirectory: true)
                .appendingPathComponent("recordings", isDirectory: true),
            store: JSONFileStore(name: "recording-queue"),
            onFailure: onFailure
        )
    }

    public nonisolated func fileURL(_ fileName: String) -> URL {
        directory.appendingPathComponent(fileName)
    }

    /// The GPX file name for a recording started at [startedAt].
    public nonisolated func fileName(startedAt: Date) -> String {
        "kondis-\(Int64((startedAt.timeIntervalSince1970 * 1000).rounded())).gpx"
    }

    public func enqueue(_ recording: QueuedRecording) async throws {
        try await store.update(default: []) { queue in
            queue.removeAll { $0.localActivityId == recording.localActivityId }
            queue.append(recording)
        }
    }

    /// [accountKey]'s recordings still waiting, newest first.
    public func queued(accountKey: String) async -> [QueuedRecording] {
        let all = await store.load() ?? []
        return all.filter { $0.accountKey == accountKey }.sorted { $0.startedAt > $1.startedAt }
    }

    /// Whether opening the app is worth a sync: a recording of [accountKey]'s still has to reach the server, or did, and
    /// one request tells what became of it. One without an upload id does not count, because looking for its activity
    /// takes many requests, and neither does one the server could not import.
    public func hasUnsent(accountKey: String) async -> Bool {
        await queued(accountKey: accountKey).contains { !$0.uploadStarted || ($0.uploadId != nil && $0.refusal == nil) }
    }

    /// The server's id for a recording this queue uploaded and found, if it has.
    public func uploadedActivityId(localActivityId: String) -> String? {
        uploaded[localActivityId]
    }

    /// Uploads [accountKey]'s queued recordings; returns true while any remain queued. A call made while
    /// another runs waits for it and then runs again, so a recording queued meanwhile is not skipped. Cancelling the
    /// caller stops its upload, and the recording stays queued.
    @discardableResult
    public func sync(accountKey: String, api: @escaping KondisAPIProvider) async -> Bool {
        while let current = running {
            _ = await current.value
            if running == current { running = nil }
        }
        let task = Task { await self.run(accountKey: accountKey, api: api) }
        running = task
        let remaining = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        if running == task { running = nil }
        return remaining
    }

    private func run(accountKey: String, api: KondisAPIProvider) async -> Bool {
        let workouts = (await store.load() ?? [])
            .filter { $0.accountKey == accountKey }
            .sorted { $0.startedAt < $1.startedAt }
        let new = workouts.filter { !$0.uploadStarted }
        let sentNew = await send(new, api: api)
        // Also after a failure: a file the server refuses must not keep it from finding the others.
        // Whoever saved a new one is watching, and should not have to wait for the others as well.
        let foundOld = await find(workouts.filter(\.uploadStarted), lookOnce: !new.isEmpty, api: api)
        guard sentNew, foundOld else { return true }
        return !(await queued(accountKey: accountKey)).isEmpty
    }

    /// Uploads [workouts], and then finds the activity of each: none waits for the server to import another. False when
    /// one failed, which leaves it for the next try.
    private func send(_ workouts: [QueuedRecording], api: KondisAPIProvider) async -> Bool {
        var sent: [QueuedRecording] = []
        var succeeded = true
        for var workout in workouts {
            let file = fileURL(workout.gpxFileName)
            guard FileManager.default.fileExists(atPath: file.path) else {
                // The file is gone (the system cleared it); nothing can ever upload it.
                onFailure("Dropped a queued recording whose GPX is missing", KondisError(workout.gpxFileName))
                await remove(workout.localActivityId)
                continue
            }
            do {
                let data = try Data(contentsOf: file)
                let answer = try await api().uploadActivity(
                    MultipartFile(fileName: workout.gpxFileName, mimeType: "application/gpx+xml", data: data),
                    externalId: workout.localActivityId,
                    name: workout.title
                )
                workout.uploadId = answer.uploadId
                try await store.update(default: []) { [workout] queue in
                    for index in queue.indices where queue[index].localActivityId == workout.localActivityId {
                        queue[index].uploadStarted = true
                        queue[index].uploadId = workout.uploadId
                        queue[index].refusal = nil
                    }
                }
            } catch {
                onFailure("Could not upload a queued recording", error)
                if error is HTTPError { await saveRefusal(errorReason(error), of: workout.localActivityId) }
                succeeded = false
                if stopsEveryUpload(error) { break }
                continue
            }
            if workout.uploadId != nil {
                sent.append(workout)
            } else {
                // Only its start tells which activity it became, so it has to be found before the next is sent.
                guard await find([workout], lookOnce: false, api: api) else { return false }
            }
        }
        return await find(sent, lookOnce: false, api: api) && succeeded
    }

    /// Finds the activity of each of [workouts], which the server has. False when one failed.
    private func find(_ workouts: [QueuedRecording], lookOnce: Bool, api: KondisAPIProvider) async -> Bool {
        var succeeded = true
        for workout in workouts {
            do {
                guard let found = try await findUploadedActivity(workout, lookOnce: lookOnce, api: api) else { continue }
                if !found.named, !workout.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    _ = try await api().updateActivity(id: found.id, ActivityUpdate(name: workout.title))
                }
                uploaded[workout.localActivityId] = found.id
                await remove(workout.localActivityId)
                try? FileManager.default.removeItem(at: fileURL(workout.gpxFileName))
            } catch {
                onFailure("Could not match an uploaded recording to its activity", error)
                succeeded = false
                if stopsEveryUpload(error) { break }
            }
        }
        return succeeded
    }

    private func findUploadedActivity(
        _ workout: QueuedRecording,
        lookOnce: Bool,
        api: KondisAPIProvider
    ) async throws -> (id: String, named: Bool)? {
        guard let expected = KondisDate.parse(workout.startedAt) else { return nil }
        // Activities come with their tracks. A recording just finished is among the first few, so more are only
        // asked for when those few are all newer.
        var limit = Self.firstPageSize
        let attempts = lookOnce || waitedFor.contains(workout.localActivityId) ? 1 : matchAttempts
        for attempt in 0 ..< attempts {
            if let uploadId = workout.uploadId {
                let upload: ActivityUpload
                do {
                    upload = try await api().upload(id: uploadId)
                } catch where isHTTPStatus(error, [404]) {
                    // The server lost it, as when it went back to a backup. Another activity could have the same start, so
                    // the next sync sends the file again. A server that has it after all knows it by its id or contents.
                    await sendAgain(workout.localActivityId)
                    return nil
                }
                if let id = upload.activityId {
                    // The name went with the file, unless the server had that already.
                    guard upload.status == "duplicate" else { return (id, true) }
                    return try await (id, api().activity(id: id).name?.isEmpty == false)
                }
                // The server tries a file again for a while, so only the last answer counts.
                if attempt == attempts - 1, let error = upload.error {
                    await saveRefusal(error, of: workout.localActivityId)
                }
            } else {
                var activities = try await api().activities(limit: limit).activities
                if limit == Self.firstPageSize, activities.count >= limit, !Self.reachesPast(expected, activities) {
                    limit = Self.fullPageSize
                    activities = try await api().activities(limit: limit).activities
                }
                if let match = Self.match(startedAt: workout.startedAt, title: workout.title, in: activities) {
                    return (match, false)
                }
            }
            if attempt < attempts - 1 { try await Task.sleep(for: matchDelay) }
        }
        if attempts == matchAttempts { waitedFor.insert(workout.localActivityId) }
        return nil
    }

    /// Whether [activities], newest first, go back past the time when a recording started at [start] could have
    /// become an activity.
    private static func reachesPast(_ start: Date, _ activities: [Activity]) -> Bool {
        guard let oldest = activities.last.flatMap({ KondisDate.parse($0.startedAt) }) else { return false }
        return oldest < start.addingTimeInterval(-matchWindow)
    }

    private func saveRefusal(_ reason: String, of localActivityId: String) async {
        do {
            try await store.update(default: []) { queue in
                for index in queue.indices where queue[index].localActivityId == localActivityId {
                    queue[index].refusal = reason
                }
            }
        } catch {
            onFailure("Could not update the recording queue", error)
        }
    }

    private func sendAgain(_ localActivityId: String) async {
        do {
            try await store.update(default: []) { queue in
                for index in queue.indices where queue[index].localActivityId == localActivityId {
                    queue[index].uploadStarted = false
                    queue[index].uploadId = nil
                }
            }
        } catch {
            onFailure("Could not update the recording queue", error)
        }
    }

    private func remove(_ localActivityId: String) async {
        do {
            try await store.update(default: []) { queue in
                queue.removeAll { $0.localActivityId == localActivityId }
            }
        } catch {
            onFailure("Could not update the recording queue", error)
        }
    }

    /// The activity in [activities] that a recording started at [startedAt] with [title] became: started
    /// within two minutes of it, named [title] or not named, and the closest in time.
    public static func match(startedAt: String, title: String, in activities: [Activity]) -> String? {
        guard let expected = KondisDate.parse(startedAt) else { return nil }
        return activities
            .compactMap { activity -> (id: String, offset: TimeInterval)? in
                guard let actual = KondisDate.parse(activity.startedAt) else { return nil }
                let offset = abs(actual.timeIntervalSince(expected))
                guard offset <= matchWindow, activity.name == title || activity.name == nil else { return nil }
                return (activity.id, offset)
            }
            .min { $0.offset < $1.offset }?
            .id
    }
}
