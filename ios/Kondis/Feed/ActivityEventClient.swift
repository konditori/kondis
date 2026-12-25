import Foundation
import KondisCore

/// Live activity events from the server's WebSocket (`/events`), as the Android client's ActivityEventClient
/// gets them: likes, comments and edits of one activity, and other people's strength workouts as they lift.
///
/// Each stream holds its own connection, which asks `POST auth/activity-events-ticket` for a one-time ticket,
/// reconnects after it drops, less and less often while that fails (`ReconnectBackoff`), and closes when the
/// stream's consumer stops (its task is cancelled).
/// Every (re)connection first yields `RealtimeActivityEvent.connected`, so a screen can reload what it may have
/// missed while it was offline.
///
/// The activity detail screen watches one activity with:
///
///     .task {
///         for await event in ActivityEventClient.shared.observe(activityId: id) {
///             // "connected", "activity.updated", "activity.comment.created|updated|deleted": reload the detail
///             // (and comments). "activity.like.updated" brings the new like count.
///         }
///     }
///
/// The strength screens use [observeStrength] for "strength-workout.updated" and "live-strength.updated".
final class ActivityEventClient {
    static let shared = ActivityEventClient()

    private let session: URLSession

    init(session: URLSession = URLSession(configuration: .default)) {
        self.session = session
    }

    /// Strength workouts' events: "strength-workout.updated" (with the workout's status and revision) and
    /// "live-strength.updated" (someone's live workout changed; its id is the workout id).
    func observeStrength() -> AsyncStream<RealtimeActivityEvent> { observe(activityId: nil) }

    /// The events of one activity, or with nil those of strength workouts.
    func observe(activityId: String?) -> AsyncStream<RealtimeActivityEvent> {
        let session = session
        return AsyncStream { continuation in
            let worker = Task {
                await Self.run(activityId: activityId, session: session, continuation: continuation)
            }
            continuation.onTermination = { @Sendable _ in worker.cancel() }
        }
    }

    private nonisolated static func run(
        activityId: String?,
        session: URLSession,
        continuation: AsyncStream<RealtimeActivityEvent>.Continuation
    ) async {
        var backoff = ReconnectBackoff()
        while !Task.isCancelled {
            guard await AppModel.shared.isSignedIn else {
                // Nothing to connect to until someone signs in.
                try? await Task.sleep(for: .seconds(5))
                continue
            }
            do {
                try await connect(activityId: activityId, session: session, backoff: &backoff, continuation: continuation)
            } catch {
                if Task.isCancelled { break }
                logFailure("Activity events connection failed", error)
            }
            await ReconnectWaits.shared.wait(for: backoff.closed())
        }
        continuation.finish()
    }

    /// One connection, until it drops or the task is cancelled.
    private nonisolated static func connect(
        activityId: String?,
        session: URLSession,
        backoff: inout ReconnectBackoff,
        continuation: AsyncStream<RealtimeActivityEvent>.Continuation
    ) async throws {
        let api = try await AppModel.shared.api()
        let ticket = try await api.activityEventsTicket().token
        var request = URLRequest(url: try ActivityEventProtocol.socketURL(root: api.root, ticket: ticket))
        request.setValue(api.root, forHTTPHeaderField: "Origin")
        let headers = KondisAPI.authHeaders(accessToken: api.accessToken, externalAccessToken: api.externalAccessToken)
        for (name, value) in headers {
            request.setValue(value, forHTTPHeaderField: name)
        }
        let socket = session.webSocketTask(with: request)
        socket.resume()
        defer { socket.cancel(with: .goingAway, reason: nil) }
        try await withTaskCancellationHandler {
            while true {
                let text: String?
                switch try await socket.receive() {
                case let .string(value): text = value
                case let .data(data): text = String(data: data, encoding: .utf8)
                @unknown default: text = nil
                }
                guard let text, let event = ActivityEventProtocol.parse(text) else { continue }
                if event.isConnected { backoff.connected() }
                if event.isConnected, let activityId {
                    try await socket.send(.string(ActivityEventProtocol.subscribeMessage(activityId: activityId)))
                }
                if ActivityEventProtocol.accepts(event, activityId: activityId) { continuation.yield(event) }
            }
        } onCancel: {
            socket.cancel(with: .goingAway, reason: nil)
        }
    }
}
