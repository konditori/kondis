import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

private let maxReasonLength = 200

/// An error that reads as a sentence to show the user, such as a rejected server address.
public struct KondisError: Error, LocalizedError, Hashable, Sendable {
    public var message: String
    public init(_ message: String) { self.message = message }
    public var errorDescription: String? { message }
}

/// A short, untranslated reason for [error], to show under a translated message: the HTTP status and the
/// server's message for an HTTP failure, the description of a connection failure, and otherwise the error's
/// type and message. Never a stack trace.
public func errorReason(_ error: Error) -> String {
    let reason: String
    switch error {
    case let http as HTTPError:
        reason = (["HTTP \(http.status)"] + [http.serverMessage].compactMap { $0 }).joined(separator: ": ")
    case let url as URLError:
        reason = url.localizedDescription
    case let kondis as KondisError:
        reason = kondis.message
    case let decoding as DecodingError:
        reason = "DecodingError: \(decodingDescription(decoding))"
    default:
        let typeName = String(describing: type(of: error))
        let message = (error as? LocalizedError)?.errorDescription
        reason = [typeName, message].compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: ": ")
    }
    return reason.count > maxReasonLength ? String(reason.prefix(maxReasonLength - 1)) + "…" : reason
}

private func decodingDescription(_ error: DecodingError) -> String {
    func path(_ context: DecodingError.Context) -> String {
        context.codingPath.map(\.stringValue).joined(separator: ".")
    }
    switch error {
    case let .keyNotFound(key, context): return "missing \(path(context)).\(key.stringValue)"
    case let .typeMismatch(_, context), let .valueNotFound(_, context), let .dataCorrupted(context):
        return "\(path(context)): \(context.debugDescription)"
    @unknown default: return String(describing: error)
    }
}

/// Whether the next upload would fail like this one: no connection, no valid sign-in, or a server that is not there.
public func stopsEveryUpload(_ error: Error) -> Bool {
    !(error is HTTPError) || isHTTPStatus(error, [401, 404, 408, 429, 502, 503, 504])
}

/// Whether [error] means the request was cancelled (the screen went away), which is not a failure to report.
public func isCancellation(_ error: Error) -> Bool {
    if error is CancellationError { return true }
    if let url = error as? URLError, url.code == .cancelled { return true }
    return false
}

/// Whether [error] is the server answering with one of [statuses].
public func isHTTPStatus(_ error: Error, _ statuses: Set<Int>) -> Bool {
    guard let http = error as? HTTPError else { return false }
    return statuses.contains(http.status)
}

/// Whether Kondis itself no longer accepts the session. A proxy, gateway or firewall in front of it can answer 401, 403
/// or 404 too, but without the `statusCode` that Kondis puts in its errors.
public func rejectsSession(_ error: Error) -> Bool {
    guard isHTTPStatus(error, [401, 403]), let http = error as? HTTPError,
          let root = try? JSONDecoder().decode(JSONValue.self, from: http.body), case .object = root
    else { return false }
    return root["statusCode"] == .number(Double(http.status))
}
