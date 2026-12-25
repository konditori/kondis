import Foundation
import KondisCore

/// The server's `/events` socket, read for strength events as the Android client's
/// ActivityEventClient.observeStrength reads it: `connected` each time the socket opens, then every
/// `strength-workout.updated` and `live-strength.updated`. A dropped connection opens again, less and less
/// often while that fails (`ReconnectBackoff`), for as long as the stream is read.
enum StrengthEvents {
    static func observe() -> AsyncStream<StrengthRealtimeEvent> {
        AsyncStream { continuation in
            let task = Task {
                var backoff = ReconnectBackoff()
                while !Task.isCancelled {
                    do {
                        try await connect(continuation, backoff: &backoff)
                    } catch {
                        if Task.isCancelled { break }
                        logFailure("The activity events connection failed", error)
                    }
                    await ReconnectWaits.shared.wait(for: backoff.closed())
                }
                continuation.finish()
            }
            continuation.onTermination = { @Sendable _ in task.cancel() }
        }
    }

    private static func connect(
        _ continuation: AsyncStream<StrengthRealtimeEvent>.Continuation,
        backoff: inout ReconnectBackoff
    ) async throws {
        let api = try await AppModel.shared.api()
        let ticket = try await api.activityEventsTicket().token
        guard var components = URLComponents(string: api.root + "/events") else {
            throw KondisError("Invalid server URL")
        }
        components.scheme = components.scheme == "http" ? "ws" : "wss"
        components.queryItems = [URLQueryItem(name: "ticket", value: ticket)]
        guard let url = components.url else { throw KondisError("Invalid server URL") }
        var request = URLRequest(url: url)
        request.setValue(api.root, forHTTPHeaderField: "Origin")
        let headers = KondisAPI.authHeaders(accessToken: api.accessToken, externalAccessToken: api.externalAccessToken)
        for (name, value) in headers {
            request.setValue(value, forHTTPHeaderField: name)
        }
        let socket = URLSession.shared.webSocketTask(with: request)
        socket.resume()
        defer { socket.cancel(with: .goingAway, reason: nil) }
        try await withTaskCancellationHandler {
            try await ping(socket)
            backoff.connected()
            continuation.yield(.connected)
            while true {
                let message = try await socket.receive()
                if case let .string(text) = message, let event = StrengthRealtimeEvent.parse(text) {
                    continuation.yield(event)
                }
            }
        } onCancel: {
            socket.cancel(with: .goingAway, reason: nil)
        }
    }

    /// Returns once the server answers a ping: the socket is open.
    private static func ping(_ socket: URLSessionWebSocketTask) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            socket.sendPing { @Sendable error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
    }
}
