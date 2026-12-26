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

    /// Sends [request] and reports the body bytes sent so far to [onBodySent] while it goes, for an upload's
    /// progress. A transport that cannot tell reports nothing.
    func send(_ request: URLRequest, onBodySent: @escaping @Sendable (Int64) -> Void) async throws -> (Data, HTTPURLResponse)
}

extension HTTPTransport {
    public func send(
        _ request: URLRequest,
        onBodySent _: @escaping @Sendable (Int64) -> Void
    ) async throws -> (Data, HTTPURLResponse) {
        try await send(request)
    }
}

/// URLSession without redirects: a gateway's 302 to a login page must reach the caller, not be followed.
public final class URLSessionTransport: NSObject, HTTPTransport, URLSessionTaskDelegate, @unchecked Sendable {
    public static let shared = URLSessionTransport()

    private let resourceTimeout: TimeInterval
    private let cache: URLCache?

    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.default
        // Fail a stalled request instead of leaving a spinner forever.
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = resourceTimeout
        if let cache { configuration.urlCache = cache }
        return URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }()

    override public init() {
        resourceTimeout = 300
        cache = nil
        super.init()
    }

    /// A transport whose requests may run for up to [resourceTimeout] seconds in all, for large uploads over a
    /// slow connection. A request that stalls still fails after 30 seconds without data.
    public init(resourceTimeout: TimeInterval) {
        self.resourceTimeout = resourceTimeout
        cache = nil
        super.init()
    }

    /// A transport that keeps responses in [cache] instead of the small one all requests share.
    public init(cache: URLCache) {
        resourceTimeout = 300
        self.cache = cache
        super.init()
    }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try await send(request, box: TaskBox())
    }

    public func send(
        _ request: URLRequest,
        onBodySent: @escaping @Sendable (Int64) -> Void
    ) async throws -> (Data, HTTPURLResponse) {
        let box = TaskBox()
        // The task's own count of bytes sent, read twice a second while it runs.
        let watcher = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 500_000_000)
                if let task = box.task, !Task.isCancelled { onBodySent(task.countOfBytesSent) }
            }
        }
        defer { watcher.cancel() }
        return try await send(request, box: box)
    }

    private func send(_ request: URLRequest, box: TaskBox) async throws -> (Data, HTTPURLResponse) {
        try await withTaskCancellationHandler {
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
                box.start(task)
            }
        } onCancel: {
            box.cancel()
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

/// A request's URLSession task, which may be cancelled before there is one.
private final class TaskBox: @unchecked Sendable {
    private let lock = NSLock()
    private var _task: URLSessionTask?
    private var cancelled = false

    var task: URLSessionTask? { lock.withLock { _task } }

    func start(_ task: URLSessionTask) {
        let cancelled = lock.withLock {
            _task = task
            return self.cancelled
        }
        // A task cancelled before it starts sends nothing, and still answers with an error.
        if cancelled { task.cancel() }
        task.resume()
    }

    func cancel() {
        let task = lock.withLock {
            cancelled = true
            return _task
        }
        task?.cancel()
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
