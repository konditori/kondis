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
    /// The workout as a "live-strength.updated" describes it, without the athlete. Nil when it cannot be read.
    public var live: StrengthLiveActivity?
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

    /// Whether a "strength-workout.updated" says something the [cached] active workout does not have: a newer
    /// revision, or its end. With nothing cached, a workout started elsewhere is news and one that ended is not.
    public func isNews(for cached: StrengthWorkout?) -> Bool {
        let over = status == "finished" || status == "discarded"
        guard let cached else { return !over }
        return cached.id == activityId && (over || (revision ?? 0) > cached.revision)
    }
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
            var event = RealtimeActivityEvent(type: type, activityId: id)
            event.live = try? KondisJSON.decoder().decode(LiveStrengthMessage.self, from: data).live.activity
            return event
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

    private struct LiveStrengthMessage: Decodable {
        struct Live: Decodable {
            var id: String
            var startedAt: String
            var status: String
            var progress: StrengthLiveProgress

            var activity: StrengthLiveActivity {
                StrengthLiveActivity(id: id, startedAt: startedAt, status: status, strength: progress)
            }
        }

        var live: Live
    }

    private static func intValue(_ value: JSONValue) -> Int? {
        switch value {
        case let .number(number): Int(exactly: number)
        case let .string(text): Int(text)
        default: nil
        }
    }
}

/// The live workouts on top of the feed, kept in step with the events about them.
public struct LiveStrengthList: Hashable, Sendable {
    /// What a feed still has to ask the server for.
    public enum Reload: Hashable, Sendable {
        case nothing
        /// The live workouts: one started, or the event could not be read.
        case live
        /// The activities: a workout finished, and is one now.
        case activities
    }

    public private(set) var workouts: [StrengthLiveActivity] = []

    public init() {}

    /// Takes the server's list. A workout no longer on it has finished without its event coming through.
    public mutating func replace(with current: [StrengthLiveActivity]) -> Reload {
        let shown = workouts
        workouts = current.filter { $0.strength != nil }
        return shown.allSatisfy { old in workouts.contains { $0.id == old.id } } ? .nothing : .activities
    }

    /// Takes what a "live-strength.updated" says.
    public mutating func apply(_ event: RealtimeActivityEvent) -> Reload {
        guard let update = event.live else { return .live }
        let index = workouts.firstIndex { $0.id == update.id }
        switch update.status {
        case "ended", "discarded":
            if let index { workouts.remove(at: index) }
            return update.status == "ended" ? .activities : .nothing
        default:
            guard let index else { return .live }
            workouts[index].status = update.status
            workouts[index].strength = update.strength
            return .nothing
        }
    }
}
