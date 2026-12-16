import Foundation

/// Hands out the API with the session's current credentials; the app reads them from the signed-in session.
public typealias KondisAPIProvider = @Sendable () async throws -> KondisAPI

/// Mirrors an ongoing recording to the server so followers can watch it live: creates the live activity,
/// sends new points in numbered batches, reports pauses and the end, mints share links and discards it.
/// The Android client's LiveTrackingRepository.
///
/// Calls run one at a time, so two batches can never claim the same sequence numbers.
public actor LiveTracker {
    public static let maxBatchSize = 50

    private struct Session {
        var id: String
        var sentPointCount: Int
    }

    private struct PendingStart {
        var sport: String
        var startedAt: Date
        /// Kept across retries, so a create that reached the server but whose answer was lost finds the
        /// same live activity again.
        var clientSessionId = UUID().uuidString.lowercased()
    }

    private let api: KondisAPIProvider
    private var session: Session?
    private var pendingStart: PendingStart?
    private var busy = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    public init(api: @escaping KondisAPIProvider) {
        self.api = api
    }

    /// The server's id of the live activity, once it exists.
    public var liveActivityId: String? { session?.id }

    public func start(sport: String, startedAt: Date) async throws {
        await acquire()
        defer { release() }
        session = nil
        pendingStart = PendingStart(sport: sport, startedAt: startedAt)
        try await create()
    }

    /// Sends up to one batch of the points the server has not seen yet. If creating the live activity failed
    /// earlier (no network at the start), it is created first.
    public func sync(_ recording: RecordingState) async throws {
        await acquire()
        defer { release() }
        try await syncPoints(recording)
    }

    /// Sends what is pending, then the new [status]: "recording", "paused" or "ended".
    public func updateState(_ status: String, _ recording: RecordingState) async throws {
        await acquire()
        defer { release() }
        try await syncPoints(recording)
        guard let current = session else { return }
        _ = try await api().updateLiveActivity(
            id: current.id,
            LiveActivityStateRequest(
                status: status,
                elapsedSeconds: recording.elapsedSeconds,
                distanceMeters: recording.distanceMeters
            )
        )
    }

    /// A new public link to the live activity on the web app, or nil while there is no live activity to
    /// share. Each call mints a link, so it is only asked for when the athlete shares.
    public func shareURL() async throws -> URL? {
        await acquire()
        defer { release() }
        guard let current = session else { return nil }
        let client = try await api()
        let response = try await client.createLiveActivityShare(id: current.id)
        return Self.shareURL(serverRoot: client.root, token: response.token)
    }

    public func discard() async throws {
        await acquire()
        defer { release() }
        pendingStart = nil
        guard let current = session else { return }
        try await api().discardLiveActivity(id: current.id)
        session = nil
    }

    public static func shareURL(serverRoot: String, token: String) -> URL? {
        var root = serverRoot
        if let api = root.range(of: "/api/v1") { root = String(root[..<api.lowerBound]) }
        while root.hasSuffix("/") { root.removeLast() }
        return URL(string: "\(root)/live/\(token.pathSegment)")
    }

    private func create() async throws {
        guard let start = pendingStart else { return }
        let response = try await api().createLiveActivity(LiveActivityCreateRequest(
            clientSessionId: start.clientSessionId,
            sport: start.sport,
            startedAt: KondisDate.string(from: start.startedAt)
        ))
        session = Session(id: response.id, sentPointCount: response.lastSequence)
    }

    private func syncPoints(_ recording: RecordingState) async throws {
        if session == nil { try await create() }
        guard let current = session, current.sentPointCount < recording.points.count else { return }
        let pending = recording.points[current.sentPointCount...].prefix(Self.maxBatchSize)
        let request = LiveActivityPointsRequest(
            points: pending.enumerated().map { offset, point in
                LivePointRequest(
                    sequence: current.sentPointCount + offset + 1,
                    recordedAt: KondisDate.string(from: point.recordedAt),
                    latitude: point.latitude,
                    longitude: point.longitude,
                    altitude: point.altitude,
                    accuracyMeters: point.accuracyMeters
                )
            },
            elapsedSeconds: recording.elapsedSeconds,
            distanceMeters: recording.distanceMeters
        )
        let response = try await api().uploadLivePoints(id: current.id, request)
        // The server may already have more points (a retried batch that did arrive); never resend those.
        session?.sentPointCount = max(current.sentPointCount + pending.count, response.lastSequence)
    }

    private func acquire() async {
        if busy {
            await withCheckedContinuation { waiters.append($0) }
        } else {
            busy = true
        }
    }

    private func release() {
        if waiters.isEmpty {
            busy = false
        } else {
            waiters.removeFirst().resume()
        }
    }
}
