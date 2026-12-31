import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// The photos that are not on the activity after sending, by what the athlete can do about it. Each is named by its
/// place among the picked ones, from 1.
public struct FailedPhotos: Equatable, Sendable {
    public var tooLarge: [Int]
    /// Refused by the server. Sending the same photo again does not help.
    public var refused: [Int]
    /// Could not be read, or did not arrive because of the connection, the server or the session.
    public var unsent: [Int]
    /// Whether sending the unsent ones again can help. Not when the session or the activity is gone.
    public var canRetry: Bool
    /// The last failure, short and untranslated, unless it says enough that a photo is too large or blocked.
    public var reason: String?
    /// Set when a firewall in front of the server refused one of [refused].
    public var blocked: TakeoutFirewallBlock?

    public init(
        tooLarge: [Int] = [],
        refused: [Int] = [],
        unsent: [Int] = [],
        canRetry: Bool = false,
        reason: String? = nil,
        blocked: TakeoutFirewallBlock? = nil
    ) {
        self.tooLarge = tooLarge
        self.refused = refused
        self.unsent = unsent
        self.canRetry = canRetry
        self.reason = reason
        self.blocked = blocked
    }

    public var isEmpty: Bool { tooLarge.isEmpty && refused.isEmpty && unsent.isEmpty }

    /// This result of another try, with the photos that failed for good [before] it.
    public func after(_ before: FailedPhotos) -> FailedPhotos {
        var all = self
        all.tooLarge = before.tooLarge + tooLarge
        all.refused = before.refused + refused
        if reason == nil, !before.refused.isEmpty { all.reason = before.reason }
        all.blocked = blocked ?? before.blocked
        return all
    }
}

/// The photo could not be read on this phone, for example because it is only in iCloud.
public struct UnreadablePhotoError: Error, LocalizedError {
    private let cause: String?
    public init(_ cause: Error? = nil) { self.cause = cause.map(errorReason) }
    public var errorDescription: String? { cause }
}

/// The account that picked the photos is no longer signed in.
public struct SignedOutError: Error {
    public init() {}
}

/// How long to wait before each new try of a photo that did not arrive.
private let retryAfter: [TimeInterval] = [1, 4, 10]

/// Why a photo is not on the activity.
private enum Problem {
    /// The connection broke, or the server took too long.
    case noAnswer
    /// The server answered that it cannot take the photo now.
    case serverTrouble
    /// The session or the activity is gone, so no other photo would arrive either.
    case gone
    case unreadable
    case tooLarge
    case blocked(TakeoutFirewallBlock)
    case refused

    init(_ error: Error) {
        if let block = takeoutFirewallBlock(error) {
            self = .blocked(block)
        } else if error is SignedOutError || isHTTPStatus(error, [401, 403, 404]) {
            self = .gone
        } else if isHTTPStatus(error, [413]) {
            self = .tooLarge
        } else if takeoutErrorIsTransient(error) {
            self = error is HTTPError ? .serverTrouble : .noAnswer
        } else if error is DecodingError {
            // Not from Kondis: a page from a network that wants a sign-in, for example.
            self = .noAnswer
        } else {
            self = error is UnreadablePhotoError ? .unreadable : .refused
        }
    }
}

/// Sends the photos with these numbers one after the other, which keeps their order. A photo the server refuses does
/// not stop the ones after it. One that does not arrive is sent again a few times: the server keeps a photo once, so
/// a second copy adds nothing. If there is still no answer, the ones after it would not arrive either, so it stops
/// there. If the server only answers with errors, one try of the next photo tells whether the trouble is the photo or
/// the server. Throws only when the task is cancelled.
public func sendPhotos(
    _ numbers: [Int],
    sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
    send: @escaping @Sendable (Int) async throws -> Void
) async throws -> FailedPhotos {
    var failed = FailedPhotos()
    // Whether a photo got only errors, and none has arrived since.
    var serverInDoubt = false
    for (index, number) in numbers.enumerated() {
        do {
            try await sendWithRetries(number, pauses: serverInDoubt ? [] : retryAfter, sleep: sleep, send: send)
            serverInDoubt = false
        } catch {
            if isCancellation(error) { throw error }
            let problem = Problem(error)
            switch problem {
            case .tooLarge:
                failed.tooLarge.append(number)
                continue
            case let .blocked(block):
                failed.refused.append(number)
                failed.blocked = block
                continue
            case .refused:
                failed.refused.append(number)
            case .unreadable:
                failed.unsent.append(number)
                failed.canRetry = true
            case .serverTrouble where !serverInDoubt:
                serverInDoubt = true
                failed.unsent.append(number)
                failed.canRetry = true
            case .noAnswer, .serverTrouble, .gone:
                failed.unsent += numbers[index...]
                if case .gone = problem { failed.canRetry = false } else { failed.canRetry = true }
                failed.reason = errorReason(error)
                return failed
            }
            failed.reason = errorReason(error)
        }
    }
    return failed
}

private func sendWithRetries(
    _ number: Int,
    pauses: [TimeInterval],
    sleep: (TimeInterval) async throws -> Void,
    send: (Int) async throws -> Void
) async throws {
    for pause in pauses {
        do {
            return try await send(number)
        } catch {
            guard mayPass(error) else { throw error }
        }
        try await sleep(pause)
    }
    try await send(number)
}

/// Whether another try can help. After a time-out it only makes the athlete wait longer.
private func mayPass(_ error: Error) -> Bool {
    if let url = error as? URLError, url.code == .timedOut { return false }
    switch Problem(error) {
    case .noAnswer, .serverTrouble: return true
    default: return false
    }
}
