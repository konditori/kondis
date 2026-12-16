import Foundation

public enum ServerURL {
    static let apiBasePath = "/api/v1/"

    /// Turns what someone typed as the server address into the deployment root URL that is stored and called,
    /// without a trailing slash. An address without a scheme gets `https://`, so `kondis.example.com` and
    /// `192.168.1.10:2293` both work; plain HTTP must be asked for with an explicit `http://`. A scheme is only
    /// recognised by `://`, since `192.168.1.10:2293` would otherwise read as the scheme `192.168.1.10`.
    public static func normalize(_ value: String) throws -> String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let schemeRange = trimmed.range(of: "://")
        if let schemeRange {
            let scheme = trimmed[..<schemeRange.lowerBound].lowercased()
            guard scheme == "http" || scheme == "https" else {
                throw KondisError("Server URL must use http:// or https://")
            }
        }
        let withScheme = schemeRange == nil ? "https://\(trimmed)" : trimmed
        guard !trimmed.isEmpty,
              !withScheme.contains(where: \.isWhitespace),
              let components = URLComponents(string: withScheme),
              let scheme = components.scheme?.lowercased(),
              let rawHost = components.host, !rawHost.isEmpty
        else { throw KondisError("Server URL is invalid") }

        let path = components.percentEncodedPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard path.isEmpty else {
            throw KondisError("Enter the server URL (without \(apiBasePath.dropLast()))")
        }

        var host = rawHost.lowercased()
        if host.contains(":"), !host.hasPrefix("[") { host = "[\(host)]" }
        let defaultPort = scheme == "https" ? 443 : 80
        let port = components.port.flatMap { $0 == defaultPort ? nil : ":\($0)" } ?? ""
        return "\(scheme)://\(host)\(port)"
    }

    /// The API prefix under a deployment root: `https://kondis.example/api/v1/`.
    public static func apiBase(_ root: String) throws -> URL {
        guard let url = URL(string: try normalize(root) + apiBasePath) else {
            throw KondisError("Server URL is invalid")
        }
        return url
    }
}

extension String {
    /// This string as one percent-encoded path segment, so an id can never add a path level.
    public var pathSegment: String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/?#")
        return addingPercentEncoding(withAllowedCharacters: allowed) ?? self
    }
}
