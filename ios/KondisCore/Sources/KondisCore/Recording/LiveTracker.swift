import Foundation

/// Hands out the API with the session's current credentials; the app reads them from the signed-in session.
public typealias KondisAPIProvider = @Sendable () async throws -> KondisAPI

/// Mirrors an ongoing recording to the server so followers can watch it live: creates the live activity,
/// sends new points in numbered batches, reports pauses and the end, mints share links and discards it.
/// The Android client's LiveTrackingRepository.
///
/// Calls run one at a time, so two batches can never claim the same sequence numbers.
public actor LiveTracker {
    /// The most the server takes at once.
    public static let maxBatchSize = 100
    public static let syncInterval: Duration = .seconds(10)
    public static let maxRetryDelay: Duration = .seconds(60)

    private struct Session {
        var id: String
        var sentPointCount: Int
    }

    private struct PendingStart {
        var sport: String
        var startedAt: Date
        /// Kept across retries, so a create that reached the server but whose answer was lost finds the
        /// same live activity again.
        var clientSessionId: String
    }

    private let api: KondisAPIProvider
    private let now: @Sendable () -> ContinuousClock.Instant
    private var session: Session?
    private var pendingStart: PendingStart?
    private var busy = false
    private(set) var waiters: [CheckedContinuation<Void, Never>] = []
    private var nextSyncAt: ContinuousClock.Instant
    private var retryDelay = LiveTracker.syncInterval

    /// [now] is a clock that never goes backwards and keeps running while the phone sleeps.
    public init(
        api: @escaping KondisAPIProvider,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now }
    ) {
        self.api = api
        self.now = now
        nextSyncAt = now()
    }

    /// The server's id of the live activity, once it exists.
    public var liveActivityId: String? { session?.id }

    /// Follows a new recording, or goes on with a restored one: the server knows a live activity by its
    /// [sessionId], and says how many points it already has.
    public func start(
        sport: String,
        startedAt: Date,
        sessionId: String = UUID().uuidString.lowercased()
    ) async throws {
        await acquire()
        defer { release() }
        session = nil
        pendingStart = PendingStart(sport: sport, startedAt: startedAt, clientSessionId: sessionId)
        retryDelay = Self.syncInterval
        try await paced { try await create() }
    }

    /// Whether [sync] has something to send, and the last attempt was long enough ago.
    public func syncDue(_ recording: RecordingState) -> Bool {
        guard !busy, now() >= nextSyncAt else { return false }
        guard let current = session else { return pendingStart != nil }
        return current.sentPointCount < recording.points.count
    }

    /// Sends every point the server has not seen yet, unless another call is already running. If creating the
    /// live activity failed earlier (no network at the start), it is created first. A call that starts to wait
    /// meanwhile goes after the batch being sent; the next sync sends the rest.
    public func sync(_ recording: RecordingState) async throws {
        guard !busy else { return }
        busy = true
        defer { release() }
        try await paced {
            try await sendPoints(recording) { waiters.isEmpty }
        }
    }

    /// Sends what is pending, then the new [status]: "recording", "paused" or "ended".
    public func updateState(_ status: String, _ recording: RecordingState) async throws {
        await acquire()
        defer { release() }
        try await paced {
            try await sendPoints(recording)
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

    /// Calls the server, then schedules the next sync: later each time while calls keep failing.
    private func paced(_ send: () async throws -> Void) async throws {
        do {
            try await send()
        } catch {
            nextSyncAt = now() + retryDelay
            retryDelay = min(retryDelay * 2, Self.maxRetryDelay)
            throw error
        }
        retryDelay = Self.syncInterval
        nextSyncAt = now() + retryDelay
    }

    /// Sends the points the server does not have yet, in batches, for as long as [mayContinue].
    private func sendPoints(_ recording: RecordingState, while mayContinue: () -> Bool = { true }) async throws {
        if session == nil { try await create() }
        while let current = session, current.sentPointCount < recording.points.count {
            let batch = recording.points[current.sentPointCount...].prefix(Self.maxBatchSize)
            let request = LiveActivityPointsRequest(
                points: batch.enumerated().map { offset, point in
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
            session?.sentPointCount = max(current.sentPointCount + batch.count, response.lastSequence)
            guard mayContinue() else { return }
        }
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
