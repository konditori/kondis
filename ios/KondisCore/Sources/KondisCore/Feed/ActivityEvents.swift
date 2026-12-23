import Foundation

/// A change the server announced on its activity events socket.
public struct RealtimeActivityEvent: Hashable, Sendable {
    /// "connected" (sent when the socket opens, so a screen can catch up on what it missed while offline),
    /// "activity.updated", "activity.comment.created", "activity.comment.updated", "activity.comment.deleted",
    /// "activity.like.updated", "strength-workout.updated" or "live-strength.updated".
    public var type: String
    /// The activity, or for the strength events the workout. Empty for "connected".
    public var activityId: String
    /// A strength workout's revision.
    public var revision: Int?
    /// A strength workout's status: active, finished or discarded.
    public var status: String?
    /// The activity's like count, in "activity.like.updated".
    public var likeCount: Int?

    public init(
        type: String,
        activityId: String,
        revision: Int? = nil,
        status: String? = nil,
        likeCount: Int? = nil
    ) {
        self.type = type
        self.activityId = activityId
        self.revision = revision
        self.status = status
        self.likeCount = likeCount
    }

    public static let connected = RealtimeActivityEvent(type: "connected", activityId: "")

    public var isConnected: Bool { type == "connected" }
    public var isStrength: Bool { type == "strength-workout.updated" || type == "live-strength.updated" }
}

/// The wire format of the server's activity events WebSocket (`/events?ticket=…`), shared with the web client's
/// realtime.ts.
public enum ActivityEventProtocol {
    static let activityTypes: Set<String> = [
        "activity.updated",
        "activity.comment.created",
        "activity.comment.updated",
        "activity.comment.deleted",
        "activity.like.updated",
    ]

    /// The socket's address under a deployment root, with the one-time [ticket] from
    /// `POST auth/activity-events-ticket`.
    public static func socketURL(root: String, ticket: String) throws -> URL {
        let normalized = try ServerURL.normalize(root)
        guard var components = URLComponents(string: normalized) else { throw KondisError("Server URL is invalid") }
        components.scheme = components.scheme == "http" ? "ws" : "wss"
        components.path = "/events"
        components.queryItems = [URLQueryItem(name: "ticket", value: ticket)]
        guard let url = components.url else { throw KondisError("Server URL is invalid") }
        return url
    }

    /// The message that asks for one activity's events once the socket is open.
    public static func subscribeMessage(activityId: String) -> String {
        let body: JSONValue = ["type": "activity.subscribe", "activityId": .string(activityId)]
        guard let data = try? KondisJSON.encoder().encode(body), let text = String(data: data, encoding: .utf8) else {
            return ""
        }
        return text
    }

    /// The event in a socket message, or nil for one the app does not use or cannot read (the server may add
    /// types later).
    public static func parse(_ text: String) -> RealtimeActivityEvent? {
        guard let data = text.data(using: .utf8),
              let root = try? KondisJSON.decoder().decode(JSONValue.self, from: data),
              let type = root["type"]?.stringValue
        else { return nil }
        switch type {
        case "connected":
            return .connected
        case "strength-workout.updated":
            guard let workout = root["workout"], let id = workout["id"]?.stringValue else { return nil }
            return RealtimeActivityEvent(
                type: type,
                activityId: id,
                revision: workout["revision"].flatMap(intValue),
                status: workout["status"]?.stringValue
            )
        case "live-strength.updated":
            guard let id = root["live"]?["progress"]?["workoutId"]?.stringValue else { return nil }
            return RealtimeActivityEvent(type: type, activityId: id)
        default:
            guard activityTypes.contains(type), let activity = root["activity"], let id = activity["id"]?.stringValue
            else { return nil }
            return RealtimeActivityEvent(
                type: type,
                activityId: id,
                likeCount: type == "activity.like.updated" ? activity["likeCount"].flatMap(intValue) : nil
            )
        }
    }

    /// Whether an observer of [activityId] gets [event]: a strength observer (nil) gets the strength events, an
    /// activity's observer that activity's events; both get "connected".
    public static func accepts(_ event: RealtimeActivityEvent, activityId: String?) -> Bool {
        if event.isConnected { return true }
        guard let activityId else { return event.isStrength }
        return !event.isStrength && event.activityId == activityId
    }

    private static func intValue(_ value: JSONValue) -> Int? {
        switch value {
        case let .number(number): Int(exactly: number)
        case let .string(text): Int(text)
        default: nil
        }
    }
}
