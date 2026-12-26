import Foundation

/// Where the active recording is checkpointed. The app uses [RecordingStore]; tests use memory.
public protocol RecordingPersistence: AnyObject {
    func load() -> RestoredRecording?
    func save(_ state: RecordingState, activeSince: Date?, elapsedBeforeActive: Int64)
    func clear()
}

public struct RestoredRecording: Hashable, Sendable {
    public var state: RecordingState
    public var activeSince: Date?
    public var elapsedBeforeActive: Int64

    public init(state: RecordingState, activeSince: Date?, elapsedBeforeActive: Int64) {
        self.state = state
        self.activeSince = activeSince
        self.elapsedBeforeActive = elapsedBeforeActive
    }
}

/// The checkpoint file's shape: timestamps as ISO 8601 strings, the mode by name. The points are in a file of
/// their own, see [RecordingPointsFile].
public struct StoredRecording: Codable, Hashable, Sendable {
    /// Only app versions that kept the whole recording in one file wrote these.
    public struct Point: Codable, Hashable, Sendable {
        public var latitude: Double
        public var longitude: Double
        public var altitude: Double?
        public var recordedAt: String
        public var accuracyMeters: Float
    }

    public var mode: String
    public var startedAt: String?
    public var elapsedSeconds: Int64
    public var distanceMeters: Double
    public var points: [Point]?
    /// The points that belong to this checkpoint, or nil while there are none.
    public var pointsFile: RecordingPointsFile?
    public var errorMessage: String?
    public var activeSince: String?
    public var elapsedBeforeActive: Int64
    public var sport: String?
    public var liveSessionId: String?

    init(state: RecordingState, pointsFile: RecordingPointsFile?, activeSince: Date?, elapsedBeforeActive: Int64) {
        mode = state.mode.rawValue
        startedAt = state.startedAt.map(KondisDate.string(from:))
        elapsedSeconds = state.elapsedSeconds
        distanceMeters = state.distanceMeters
        self.pointsFile = pointsFile
        errorMessage = state.errorMessage
        self.activeSince = activeSince.map(KondisDate.string(from:))
        self.elapsedBeforeActive = elapsedBeforeActive
        sport = state.sport
        liveSessionId = state.liveSessionId
    }

    /// The recording to resume, or nil when the checkpoint holds nothing worth resuming (an idle or saved
    /// recording, an unknown mode, or a timestamp that does not parse). Has no points when they are in
    /// [pointsFile].
    public func restored() -> RestoredRecording? {
        guard let mode = RecordingMode(rawValue: mode), mode != .idle, mode != .saved else { return nil }
        var restoredPoints: [TrackPoint] = []
        for point in points ?? [] {
            guard let recordedAt = KondisDate.parse(point.recordedAt) else { return nil }
            restoredPoints.append(TrackPoint(
                latitude: point.latitude,
                longitude: point.longitude,
                altitude: point.altitude,
                recordedAt: recordedAt,
                accuracyMeters: point.accuracyMeters
            ))
        }
        return RestoredRecording(
            state: RecordingState(
                mode: mode,
                startedAt: startedAt.flatMap(KondisDate.parse),
                elapsedSeconds: elapsedSeconds,
                distanceMeters: distanceMeters,
                points: restoredPoints,
                errorMessage: errorMessage,
                sport: sport ?? "run",
                liveSessionId: liveSessionId
            ),
            activeSince: activeSince.flatMap(KondisDate.parse),
            elapsedBeforeActive: elapsedBeforeActive
        )
    }
}

/// Checkpoints the active recording to Application Support, so that a long track is not written again each time.
///
/// New points go to the end of a points file, then a small JSON file that says how much of it counts replaces
/// the previous one. A crash between the two leaves the previous checkpoint, and bytes that do not count are
/// dropped by the next one.
///
/// Encoding and writing takes milliseconds, too slow for the main thread that delivers GPS fixes. Writes run in
/// order off the caller's thread, and a write that a newer save or clear has replaced is skipped; the newer
/// save stores its points too.
public final class RecordingStore: RecordingPersistence, @unchecked Sendable {
    /// What the points file on disk holds.
    private struct StoredPoints {
        var file: RecordingPointsFile
        var startedAt: Date?
        var last: Date
    }

    public let file: JSONFileStore<StoredRecording>
    private let onFailure: @Sendable (Error) -> Void
    private let lock = NSLock()
    private var generation = 0
    private var tail: Task<Void, Never>?
    /// Set by [load] and by the writes, which run one at a time.
    private var storedPoints: StoredPoints?

    public init(
        file: JSONFileStore<StoredRecording> = JSONFileStore(name: "recording-active"),
        onFailure: @escaping @Sendable (Error) -> Void = { _ in }
    ) {
        self.file = file
        self.onFailure = onFailure
    }

    /// Reads the checkpoint synchronously: it runs once, when the app starts, before the record screen shows.
    public func load() -> RestoredRecording? {
        // No checkpoint is the usual case: nothing was recording.
        guard let data = try? Data(contentsOf: file.url) else { return nil }
        do {
            let stored = try KondisJSON.decoder().decode(StoredRecording.self, from: data)
            guard var restored = stored.restored() else { return nil }
            if let pointsFile = stored.pointsFile {
                let points = try pointsFile.read(in: directory)
                restored.state.points = points
                if points.count == pointsFile.count, let last = points.last {
                    let known = StoredPoints(file: pointsFile, startedAt: restored.state.startedAt, last: last.recordedAt)
                    lock.withLock { storedPoints = known }
                } else {
                    // The next save writes the points that are left to a new file.
                    onFailure(KondisError("Restored \(points.count) of \(pointsFile.count) recorded points"))
                }
            }
            return restored
        } catch {
            onFailure(error)
            return nil
        }
    }

    public func save(_ state: RecordingState, activeSince: Date?, elapsedBeforeActive: Int64) {
        enqueue { store in
            // The previous checkpoint stays intact on failure; the next save tries again.
            try await store.write(state, activeSince: activeSince, elapsedBeforeActive: elapsedBeforeActive)
        }
    }

    public func clear() {
        enqueue { store in
            store.lock.withLock { store.storedPoints = nil }
            await store.file.clear()
            RecordingPointsFile.removeAll(in: store.directory, except: nil)
        }
    }

    /// Waits until every write asked for so far has finished.
    public func flush() async {
        let pending = lock.withLock { tail }
        await pending?.value
    }

    private var directory: URL { file.url.deletingLastPathComponent() }

    private func write(_ state: RecordingState, activeSince: Date?, elapsedBeforeActive: Int64) async throws {
        let previous = lock.withLock { storedPoints }
        var pointsFile = state.hasLocation ? RecordingPointsFile() : nil
        if let previous, continues(previous, state) { pointsFile = previous.file }
        let isNewFile = pointsFile?.name != previous?.file.name
        do {
            try pointsFile?.store(state.points, in: directory)
            try await file.save(StoredRecording(
                state: state,
                pointsFile: pointsFile,
                activeSince: activeSince,
                elapsedBeforeActive: elapsedBeforeActive
            ))
        } catch {
            if isNewFile { pointsFile?.remove(in: directory) }
            throw error
        }
        let stored = pointsFile.flatMap { file in
            state.points.last.map { StoredPoints(file: file, startedAt: state.startedAt, last: $0.recordedAt) }
        }
        lock.withLock { storedPoints = stored }
        if isNewFile { RecordingPointsFile.removeAll(in: directory, except: pointsFile?.name) }
    }

    /// Whether [state] is the recording that [stored] has the first points of; a recording only ever adds points.
    private func continues(_ stored: StoredPoints, _ state: RecordingState) -> Bool {
        let count = stored.file.count
        return stored.startedAt == state.startedAt && state.points.indices.contains(count - 1) &&
            state.points[count - 1].recordedAt == stored.last && stored.file.isComplete(in: directory)
    }

    private func enqueue(_ write: @escaping @Sendable (RecordingStore) async throws -> Void) {
        lock.withLock {
            generation += 1
            let ticket = generation
            let previous = tail
            tail = Task {
                await previous?.value
                guard self.isCurrent(ticket) else { return }
                do { try await write(self) } catch { self.onFailure(error) }
            }
        }
    }

    private func isCurrent(_ ticket: Int) -> Bool {
        lock.withLock { generation == ticket }
    }
}
