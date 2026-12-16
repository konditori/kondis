import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// A response the server answered with a status outside 2xx. Redirects are not followed, so a 3xx
/// arrives here too.
public struct HTTPError: Error, LocalizedError, Hashable, Sendable {
    public var status: Int
    public var body: Data
    public var headers: [String: String]

    public init(status: Int, body: Data = Data(), headers: [String: String] = [:]) {
        self.status = status
        self.body = body
        self.headers = headers
    }

    /// The `message` of a Kondis error body (`{"message": …, "error": …, "statusCode": …}`), or nil when the
    /// body is not one, as with an HTML page from a proxy in front of the server.
    public var serverMessage: String? {
        guard let root = try? JSONDecoder().decode(JSONValue.self, from: body.prefix(8192)),
              case .object = root,
              let element = root["message"] ?? root["error"],
              let text = Self.messageText(element), !text.trimmingCharacters(in: .whitespaces).isEmpty
        else { return nil }
        return text
    }

    private static func messageText(_ element: JSONValue) -> String? {
        switch element {
        case let .string(value): value
        case let .array(values): values.compactMap(messageText).joined(separator: "; ")
        default: nil
        }
    }

    public var errorDescription: String? { errorReason(self) }

    public func header(_ name: String) -> String? {
        headers.first { $0.key.caseInsensitiveCompare(name) == .orderedSame }?.value
    }
}

/// Sends one request. Tests replace it with a fake.
public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

/// URLSession without redirects: a gateway's 302 to a login page must reach the caller, not be followed.
public final class URLSessionTransport: NSObject, HTTPTransport, URLSessionTaskDelegate, @unchecked Sendable {
    public static let shared = URLSessionTransport()

    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.default
        // Fail a stalled request instead of leaving a spinner forever.
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 300
        return URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }()

    override public init() { super.init() }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let box = TaskBox()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let task = session.dataTask(with: request) { data, response, error in
                    if let error {
                        continuation.resume(throwing: error)
                    } else if let response = response as? HTTPURLResponse {
                        continuation.resume(returning: (data ?? Data(), response))
                    } else {
                        continuation.resume(throwing: URLError(.badServerResponse))
                    }
                }
                box.task = task
                task.resume()
            }
        } onCancel: {
            box.task?.cancel()
        }
    }

    public func urlSession(
        _: URLSession,
        task _: URLSessionTask,
        willPerformHTTPRedirection _: HTTPURLResponse,
        newRequest _: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

private final class TaskBox: @unchecked Sendable {
    private let lock = NSLock()
    private var _task: URLSessionTask?
    var task: URLSessionTask? {
        get { lock.lock(); defer { lock.unlock() }; return _task }
        set { lock.lock(); _task = newValue; lock.unlock() }
    }
}

extension HTTPURLResponse {
    var headerDictionary: [String: String] {
        var result: [String: String] = [:]
        for (key, value) in allHeaderFields {
            if let key = key as? String, let value = value as? String { result[key] = value }
        }
        return result
    }
}
