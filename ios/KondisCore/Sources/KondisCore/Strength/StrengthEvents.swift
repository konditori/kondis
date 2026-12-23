import Foundation

/// A strength event from the server's `/events` socket, as the Android client's ActivityEventClient reads it:
/// the lifter's own workout changed (`strength-workout.updated`, with its revision and status), or a workout
/// someone shows live moved on (`live-strength.updated`). `connected` is sent when the socket opens, so a
/// screen catches up on what it missed while it was closed.
public struct StrengthRealtimeEvent: Hashable, Sendable {
    public var type: String
    /// The workout's id.
    public var activityId: String
    public var revision: Int?
    /// A strength workout's status: active, finished or discarded.
    public var status: String?

    public init(type: String, activityId: String, revision: Int? = nil, status: String? = nil) {
        self.type = type
        self.activityId = activityId
        self.revision = revision
        self.status = status
    }

    public static let connected = StrengthRealtimeEvent(type: "connected", activityId: "")

    /// Whether a `strength-workout.updated` says something the `cached` active workout does not have: a newer
    /// revision, or its end. With nothing cached, a workout started elsewhere is news and one that ended is not.
    public func isNews(for cached: StrengthWorkout?) -> Bool {
        let over = status == "finished" || status == "discarded"
        guard let cached else { return !over }
        return cached.id == activityId && (over || (revision ?? 0) > cached.revision)
    }

    /// The strength event in a socket message, or nil for any other message.
    public static func parse(_ text: String) -> StrengthRealtimeEvent? {
        guard let root = try? KondisJSON.decoder().decode(JSONValue.self, from: Data(text.utf8)),
              let type = root["type"]?.stringValue
        else { return nil }
        switch type {
        case "strength-workout.updated":
            guard let workout = root["workout"], let id = workout["id"]?.stringValue else { return nil }
            let revision: Int? = switch workout["revision"] {
            case let .number(value)?: Int(exactly: value)
            case let .string(value)?: Int(value)
            default: nil
            }
            return StrengthRealtimeEvent(
                type: type,
                activityId: id,
                revision: revision,
                status: workout["status"]?.stringValue
            )
        case "live-strength.updated":
            guard let id = root["live"]?["progress"]?["workoutId"]?.stringValue else { return nil }
            return StrengthRealtimeEvent(type: type, activityId: id)
        default:
            return nil
        }
    }
}
