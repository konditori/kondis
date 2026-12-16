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

/// The checkpoint file's shape, the same as the Android client's `recording/active.json` (timestamps as ISO
/// 8601 strings, the mode by name), plus the sport.
public struct StoredRecording: Codable, Hashable, Sendable {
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
    public var points: [Point]
    public var errorMessage: String?
    public var activeSince: String?
    public var elapsedBeforeActive: Int64
    public var sport: String?

    public init(state: RecordingState, activeSince: Date?, elapsedBeforeActive: Int64) {
        mode = state.mode.rawValue
        startedAt = state.startedAt.map(KondisDate.string(from:))
        elapsedSeconds = state.elapsedSeconds
        distanceMeters = state.distanceMeters
        points = state.points.map {
            Point(
                latitude: $0.latitude,
                longitude: $0.longitude,
                altitude: $0.altitude,
                recordedAt: KondisDate.string(from: $0.recordedAt),
                accuracyMeters: $0.accuracyMeters
            )
        }
        errorMessage = state.errorMessage
        self.activeSince = activeSince.map(KondisDate.string(from:))
        self.elapsedBeforeActive = elapsedBeforeActive
        sport = state.sport
    }

    /// The recording to resume, or nil when the checkpoint holds nothing worth resuming (an idle or saved
    /// recording, an unknown mode, or a timestamp that does not parse).
    public func restored() -> RestoredRecording? {
        guard let mode = RecordingMode(rawValue: mode), mode != .idle, mode != .saved else { return nil }
        var restoredPoints: [TrackPoint] = []
        restoredPoints.reserveCapacity(points.count)
        for point in points {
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
                sport: sport ?? "run"
            ),
            activeSince: activeSince.flatMap(KondisDate.parse),
            elapsedBeforeActive: elapsedBeforeActive
        )
    }
}

/// Checkpoints the active recording to a JSON file in Application Support.
///
/// Encoding and writing a long track takes tens of milliseconds, too slow for the main thread that delivers
/// GPS fixes. Writes run in order off the caller's thread, and a write that a newer save or clear has
/// replaced is skipped.
public final class RecordingStore: RecordingPersistence, @unchecked Sendable {
    public let file: JSONFileStore<StoredRecording>
    private let onFailure: @Sendable (Error) -> Void
    private let lock = NSLock()
    private var generation = 0
    private var tail: Task<Void, Never>?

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
            return try KondisJSON.decoder().decode(StoredRecording.self, from: data).restored()
        } catch {
            onFailure(error)
            return nil
        }
    }

    public func save(_ state: RecordingState, activeSince: Date?, elapsedBeforeActive: Int64) {
        enqueue { file in
            // The previous checkpoint stays intact on failure; the next save tries again.
            try await file.save(StoredRecording(
                state: state,
                activeSince: activeSince,
                elapsedBeforeActive: elapsedBeforeActive
            ))
        }
    }

    public func clear() {
        enqueue { file in await file.clear() }
    }

    /// Waits until every write asked for so far has finished.
    public func flush() async {
        let pending = lock.withLock { tail }
        await pending?.value
    }

    private func enqueue(_ write: @escaping @Sendable (JSONFileStore<StoredRecording>) async throws -> Void) {
        lock.withLock {
            generation += 1
            let ticket = generation
            let previous = tail
            let file = file
            let onFailure = onFailure
            tail = Task {
                await previous?.value
                guard self.isCurrent(ticket) else { return }
                do { try await write(file) } catch { onFailure(error) }
            }
        }
    }

    private func isCurrent(_ ticket: Int) -> Bool {
        lock.withLock { generation == ticket }
    }
}
