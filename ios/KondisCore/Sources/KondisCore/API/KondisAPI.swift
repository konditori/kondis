import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

public enum HTTPMethod: String, Sendable {
    case get = "GET", post = "POST", put = "PUT", patch = "PATCH", delete = "DELETE"
}

/// A file part of a multipart upload.
public struct MultipartFile: Sendable {
    public var fieldName: String
    public var fileName: String
    public var mimeType: String
    public var data: Data

    public init(fieldName: String = "file", fileName: String, mimeType: String, data: Data) {
        self.fieldName = fieldName
        self.fileName = fileName
        self.mimeType = mimeType
        self.data = data
    }
}

/// No response body to read.
public struct EmptyResponse: Decodable, Sendable {
    public init() {}
    public init(from _: Decoder) throws {}
}

/// The Kondis REST API at one server, with the credentials of the signed-in session.
///
/// The Kondis token goes in `X-Kondis-Authorization`, so it never collides with a perimeter gateway's own
/// `Authorization` bearer token (for example Cloudflare Access Managed OAuth), which goes in `Authorization`.
public struct KondisAPI: Sendable {
    /// The deployment root, such as `https://kondis.example`.
    public let root: String
    public let accessToken: String?
    public let externalAccessToken: String?
    public let transport: HTTPTransport
    private let apiBase: URL

    public init(
        root: String,
        accessToken: String? = nil,
        externalAccessToken: String? = nil,
        transport: HTTPTransport = URLSessionTransport.shared
    ) throws {
        self.root = try ServerURL.normalize(root)
        self.accessToken = accessToken
        self.externalAccessToken = externalAccessToken
        self.transport = transport
        apiBase = try ServerURL.apiBase(root)
    }

    public static func authHeaders(accessToken: String?, externalAccessToken: String?) -> [String: String] {
        var headers: [String: String] = [:]
        if let externalAccessToken { headers["Authorization"] = "Bearer \(externalAccessToken)" }
        if let accessToken { headers["X-Kondis-Authorization"] = "Bearer \(accessToken)" }
        return headers
    }

    /// The URL of [path] under `/api/v1/`, with [query]'s non-nil items.
    public func url(_ path: String, query: [(String, String?)] = []) throws -> URL {
        guard var components = URLComponents(url: apiBase.appendingPathComponent(path), resolvingAgainstBaseURL: false)
        else { throw KondisError("Invalid API path \(path)") }
        // appendingPathComponent percent-encodes already-encoded segments again; keep the path as written.
        components.percentEncodedPath = apiBase.path + (apiBase.path.hasSuffix("/") ? "" : "/") + path
        let items = query.compactMap { name, value in value.map { (name, $0) } }
        // URLComponents.queryItems leaves a plus sign as it is, which the server reads as a space.
        if !items.isEmpty { components.percentEncodedQuery = formEncode(items) }
        guard let url = components.url else { throw KondisError("Invalid API path \(path)") }
        return url
    }

    /// Resolves a path the API returned, such as an image's `/api/v1/activities/…/thumbnail`, against the
    /// deployment root. Nil for another origin, so the session's credentials never leave the server.
    public func resolve(_ path: String) -> URL? {
        guard let rootURL = URL(string: root + "/"), let url = URL(string: path, relativeTo: rootURL)?.absoluteURL,
              url.scheme == rootURL.scheme, url.host == rootURL.host, url.port == rootURL.port
        else { return nil }
        return url
    }

    public func request(
        _ method: HTTPMethod,
        url: URL,
        body: Data? = nil,
        contentType: String? = nil
    ) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method.rawValue
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        for (name, value) in Self.authHeaders(accessToken: accessToken, externalAccessToken: externalAccessToken) {
            request.setValue(value, forHTTPHeaderField: name)
        }
        if let body {
            request.httpBody = body
            request.setValue(contentType ?? "application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    /// Sends [request] and returns its body, throwing an [HTTPError] for a status outside 2xx.
    public func perform(_ request: URLRequest) async throws -> Data {
        let answer = try await transport.send(request)
        return try check(answer)
    }

    /// As [perform], reporting the body bytes sent so far to [onBodySent] while the request goes.
    public func perform(_ request: URLRequest, onBodySent: @escaping @Sendable (Int64) -> Void) async throws -> Data {
        let answer = try await transport.send(request, onBodySent: onBodySent)
        return try check(answer)
    }

    private func check(_ answer: (Data, HTTPURLResponse)) throws -> Data {
        let (data, response) = answer
        guard (200 ..< 300).contains(response.statusCode) else {
            throw HTTPError(status: response.statusCode, body: data, headers: response.headerDictionary)
        }
        return data
    }

    public func call<Response: Decodable>(
        _ method: HTTPMethod,
        _ path: String,
        query: [(String, String?)] = [],
        as _: Response.Type = Response.self
    ) async throws -> Response {
        let data = try await perform(request(method, url: url(path, query: query)))
        return try decode(Response.self, data)
    }

    public func call<Response: Decodable>(
        _ method: HTTPMethod,
        _ path: String,
        query: [(String, String?)] = [],
        body: some Encodable,
        as _: Response.Type = Response.self
    ) async throws -> Response {
        let encoded = try KondisJSON.encoder().encode(body)
        let data = try await perform(request(method, url: url(path, query: query), body: encoded))
        return try decode(Response.self, data)
    }

    /// A request whose body is raw bytes of [contentType], such as one piece of a file, not JSON.
    public func call<Response: Decodable>(
        _ method: HTTPMethod,
        _ path: String,
        query: [(String, String?)] = [],
        rawBody: Data,
        contentType: String,
        onBodySent: @escaping @Sendable (Int64) -> Void = { _ in },
        as _: Response.Type = Response.self
    ) async throws -> Response {
        let data = try await perform(
            request(method, url: url(path, query: query), body: rawBody, contentType: contentType),
            onBodySent: onBodySent
        )
        return try decode(Response.self, data)
    }

    /// A request whose answer has no body the app reads.
    public func send(_ method: HTTPMethod, _ path: String, query: [(String, String?)] = []) async throws {
        _ = try await perform(request(method, url: url(path, query: query)))
    }

    public func send(_ method: HTTPMethod, _ path: String, body: some Encodable) async throws {
        let encoded = try KondisJSON.encoder().encode(body)
        _ = try await perform(request(method, url: url(path), body: encoded))
    }

    /// A multipart/form-data POST with one file and any text [fields].
    public func upload<Response: Decodable>(
        _ path: String,
        file: MultipartFile,
        fields: [String: String] = [:],
        as _: Response.Type = Response.self
    ) async throws -> Response {
        let boundary = "kondis-\(UUID().uuidString)"
        let body = Self.multipartBody(boundary: boundary, file: file, fields: fields)
        let data = try await perform(
            request(.post, url: url(path), body: body, contentType: "multipart/form-data; boundary=\(boundary)")
        )
        return try decode(Response.self, data)
    }

    /// A POST whose body is [file]'s bytes alone, with any details in [query]. Photos go this way: firewalls such as
    /// Cloudflare's OWASP rules score multipart file parts as form text and block some ordinary JPEGs.
    public func uploadRaw<Response: Decodable>(
        _ path: String,
        file: MultipartFile,
        query: [(String, String?)] = [],
        as _: Response.Type = Response.self
    ) async throws -> Response {
        let data = try await perform(
            request(.post, url: url(path, query: query), body: file.data, contentType: file.mimeType)
        )
        return try decode(Response.self, data)
    }

    /// Bytes at a path the API returned (an image), with the session's credentials.
    public func data(at path: String) async throws -> Data {
        guard let url = resolve(path) else { throw KondisError("Refusing to load \(path) from another server") }
        var request = request(.get, url: url)
        request.setValue("*/*", forHTTPHeaderField: "Accept")
        return try await perform(request)
    }

    static func multipartBody(boundary: String, file: MultipartFile, fields: [String: String]) -> Data {
        var body = Data()
        func append(_ string: String) { body.append(Data(string.utf8)) }
        for (name, value) in fields.sorted(by: { $0.key < $1.key }) {
            append("--\(boundary)\r\n")
            append("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n")
            append("\(value)\r\n")
        }
        append("--\(boundary)\r\n")
        append("Content-Disposition: form-data; name=\"\(file.fieldName)\"; filename=\"\(file.fileName)\"\r\n")
        append("Content-Type: \(file.mimeType)\r\n\r\n")
        body.append(file.data)
        append("\r\n--\(boundary)--\r\n")
        return body
    }

    private func decode<Response: Decodable>(_: Response.Type, _ data: Data) throws -> Response {
        if Response.self == EmptyResponse.self { return EmptyResponse() as! Response }
        return try KondisJSON.decoder().decode(Response.self, from: data)
    }
}
