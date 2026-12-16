import Foundation

/// An action that failed: [key] names the translated message, [reason] says briefly why, untranslated.
public struct ActionError: Hashable, Sendable {
    public var key: String
    public var reason: String?

    public init(key: String, reason: String? = nil) {
        self.key = key
        self.reason = reason
    }

    public init(_ key: String, _ error: Error) {
        self.init(key: key, reason: errorReason(error))
    }
}

extension Error {
    /// The [ActionError] for a failure of the action that [key] describes.
    public func toActionError(_ key: String) -> ActionError { ActionError(key, self) }
}
