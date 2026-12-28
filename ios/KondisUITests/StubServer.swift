// The UI tests build in Swift 5 mode, which wants these closures to name self.
// swiftformat:disable redundantSelf
import Foundation
import Network

/// A tiny HTTP/1.1 server on the loopback interface, standing in for a Kondis server in UI tests (the
/// Android emulator tests use MockWebServer the same way). Each connection serves one request.
final class StubServer: @unchecked Sendable {
    struct Request: Sendable {
        var method: String
        var path: String
        /// What follows the path's question mark, or empty.
        var query: String
        var body: String
    }

    struct Response: Sendable {
        var status: Int
        var body: Data
        var type = "application/json"
        /// The answer is held back until this is true.
        var isReady: @Sendable () -> Bool = { true }

        init(status: Int, json: String) {
            self.status = status
            body = Data(json.utf8)
        }

        /// A PNG, held back until [isReady].
        init(png: Data, isReady: @escaping @Sendable () -> Bool) {
            status = 200
            body = png
            type = "image/png"
            self.isReady = isReady
        }

        static func ok(_ json: String) -> Response { Response(status: 200, json: json) }
        static let notFound = Response(status: 404, json: #"{"message":"Not found","statusCode":404}"#)
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "kondis.stub-server")
    private let handler: @Sendable (Request) -> Response
    private let lock = NSLock()
    private var _requests: [Request] = []

    var requests: [Request] { lock.withLock { _requests } }

    init(handler: @escaping @Sendable (Request) -> Response) throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        self.handler = handler
    }

    /// Starts listening and returns the base URL, such as `http://127.0.0.1:50123`.
    func start() throws -> String {
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { state in
            if case .ready = state { ready.signal() }
        }
        listener.newConnectionHandler = { [weak self] connection in self?.serve(connection) }
        listener.start(queue: queue)
        guard ready.wait(timeout: .now() + 10) == .success, let port = listener.port else {
            throw URLError(.cannotConnectToHost)
        }
        return "http://127.0.0.1:\(port.rawValue)"
    }

    func stop() { listener.cancel() }

    private func serve(_ connection: NWConnection) {
        connection.start(queue: queue)
        receive(connection, buffer: Data())
    }

    private func receive(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
            guard let self else { return }
            var buffer = buffer
            if let data { buffer.append(data) }
            if let request = Self.parse(buffer) {
                lock.withLock { self._requests.append(request) }
                self.respond(connection, self.handler(request))
            } else if complete || error != nil {
                connection.cancel()
            } else {
                self.receive(connection, buffer: buffer)
            }
        }
    }

    private func respond(_ connection: NWConnection, _ response: Response) {
        guard response.isReady() else {
            queue.asyncAfter(deadline: .now() + 0.05) { [weak self] in self?.respond(connection, response) }
            return
        }
        let head = "HTTP/1.1 \(response.status) Stub\r\nContent-Type: \(response.type)\r\n"
            + "Content-Length: \(response.body.count)\r\nConnection: close\r\n\r\n"
        connection.send(content: Data(head.utf8) + response.body, completion: .contentProcessed { _ in connection.cancel() })
    }

    /// A whole request once its headers and `Content-Length` bytes of body have arrived, else nil.
    private static func parse(_ data: Data) -> Request? {
        guard let text = String(data: data, encoding: .utf8), let end = text.range(of: "\r\n\r\n") else { return nil }
        let lines = text[..<end.lowerBound].components(separatedBy: "\r\n")
        let parts = lines.first?.split(separator: " ") ?? []
        guard parts.count >= 2 else { return nil }
        let length = lines.dropFirst()
            .first { $0.lowercased().hasPrefix("content-length:") }
            .flatMap { Int($0.split(separator: ":")[1].trimmingCharacters(in: .whitespaces)) } ?? 0
        let body = String(text[end.upperBound...])
        guard body.utf8.count >= length else { return nil }
        let target = parts[1].split(separator: "?", maxSplits: 1)
        let query = target.count > 1 ? String(target[1]) : ""
        return Request(method: String(parts[0]), path: String(target[0]), query: query, body: body)
    }
}

/// Something the test turns on while the stub server, on its own queue, looks at it.
final class Switch: @unchecked Sendable {
    private let lock = NSLock()
    private var on = false

    var isOn: Bool { lock.withLock { on } }

    func turnOn() { lock.withLock { on = true } }
}
