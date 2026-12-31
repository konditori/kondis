import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

// A takeout import: the archive goes to the server in chunks, then the server unpacks and imports it.
// The server's side of it is in server/src/api/routes/upload.ts; the web and Android clients use it the same way.

/// Where an archive comes from. Each source has its own endpoints, which take only that kind of archive and list
/// only that source's imports; starting an upload cancels only the same source's unfinished ones.
public enum TakeoutSource: String, CaseIterable, Hashable, Sendable {
    /// The .zip file Strava emails.
    case strava
    /// A takeout exported from another Kondis server.
    case kondis

    /// The source's imports, relative to `/api/v1/`.
    public var path: String { "upload/\(rawValue)/imports" }

    /// The full path of the source's imports on the server, as an administrator sees it.
    public var serverPath: String { "/api/v1/" + path }
}

/// Where an import stands. A status a newer server adds shows as importing, so the screen keeps following it.
public enum TakeoutStatus: String, Codable, CaseIterable, Hashable, Sendable {
    case receiving
    case scanning
    case uploading
    case processing
    case completed
    case failed
    case cancelled

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TakeoutStatus(rawValue: raw) ?? .processing
    }

    /// Nothing more happens to the import.
    public var isFinished: Bool { self == .completed || self == .failed || self == .cancelled }
}

/// The archive being uploaded: [received] bytes of [size] have reached the server, sent in pieces of
/// [chunkSize] bytes (the last one shorter).
public struct TakeoutArchive: Codable, Hashable, Sendable {
    public var name: String
    public var size: Int64
    public var received: Int64
    public var chunkSize: Int64
}

/// An activity of the archive that could not be imported.
public struct TakeoutFailure: Codable, Hashable, Identifiable, Sendable {
    public var itemKey: String
    public var name: String?
    public var error: String?

    public var id: String { itemKey }
}

public struct TakeoutImport: Codable, Hashable, Identifiable, Sendable {
    public var importId: String
    public var status: TakeoutStatus
    /// Nil only for imports made before the chunked upload existed.
    public var archive: TakeoutArchive?
    /// Activities found in the archive; nil until it is scanned.
    public var total: Int?
    /// Activities unpacked and queued so far.
    public var uploaded: Int
    /// Activities finished: imported, duplicate or failed.
    public var processed: Int
    public var failed: Int
    public var duplicates: Int
    /// Why the import failed, or a note such as skipped entries.
    public var error: String?
    public var failures: [TakeoutFailure]
    public var createdAt: String
    public var updatedAt: String

    public var id: String { importId }

    /// Activities that became new activities.
    public var imported: Int { max(0, processed - duplicates - failed) }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        importId = try c.decode(String.self, forKey: .importId)
        status = try c.decode(TakeoutStatus.self, forKey: .status)
        archive = try c.decodeIfPresent(TakeoutArchive.self, forKey: .archive)
        total = try c.decodeIfPresent(Int.self, forKey: .total)
        uploaded = try c.decode(.uploaded, or: 0)
        processed = try c.decode(.processed, or: 0)
        failed = try c.decode(.failed, or: 0)
        duplicates = try c.decode(.duplicates, or: 0)
        error = try c.decodeIfPresent(String.self, forKey: .error)
        failures = try c.decode(.failures, or: [])
        createdAt = try c.decode(.createdAt, or: "")
        updatedAt = try c.decode(.updatedAt, or: "")
    }
}

public struct TakeoutImportList: Codable, Hashable, Sendable {
    public var imports: [TakeoutImport]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        imports = try c.decode(.imports, or: [])
    }
}

public struct TakeoutImportCreateRequest: Codable, Hashable, Sendable {
    public var name: String
    public var size: Int64
}

/// The part of `GET capabilities` the app reads: the largest takeout archive the server accepts, which an older
/// server does not state, and whether it takes videos.
public struct UploadCapabilitiesResponse: Decodable, Hashable, Sendable {
    public var takeoutArchiveBytes: Int64?
    /// Nil from a server older than activity videos, which takes none.
    public var video: VideoUploadCapabilities?

    private enum RootKeys: String, CodingKey { case uploads }
    private enum UploadsKeys: String, CodingKey { case limits, video }
    private enum LimitsKeys: String, CodingKey { case takeoutArchiveBytes }

    public init(from decoder: Decoder) throws {
        let root = try decoder.container(keyedBy: RootKeys.self)
        let uploads = try? root.nestedContainer(keyedBy: UploadsKeys.self, forKey: .uploads)
        let limits = try? uploads?.nestedContainer(keyedBy: LimitsKeys.self, forKey: .limits)
        takeoutArchiveBytes = try limits?.decodeIfPresent(Int64.self, forKey: .takeoutArchiveBytes)
        // A video section this app cannot read counts as none, so photos still upload.
        video = (try? uploads?.decodeIfPresent(VideoUploadCapabilities.self, forKey: .video)) ?? nil
    }
}

extension KondisAPI {

    // MARK: Takeouts

    public func uploadCapabilities() async throws -> UploadCapabilitiesResponse {
        try await call(.get, "capabilities")
    }

    /// Starts an import from [source] of an archive of [size] bytes. The server cancels the account's other
    /// unfinished uploads from the same source.
    public func createTakeoutImport(_ source: TakeoutSource, name: String, size: Int64) async throws -> TakeoutImport {
        try await call(.post, source.path, body: TakeoutImportCreateRequest(name: name, size: size))
    }

    /// The account's most recent imports from [source], newest first.
    public func takeoutImports(_ source: TakeoutSource) async throws -> TakeoutImportList {
        try await call(.get, source.path)
    }

    public func takeoutImport(_ source: TakeoutSource, id: String) async throws -> TakeoutImport {
        try await call(.get, "\(source.path)/\(id.pathSegment)")
    }

    /// Sends the archive's bytes from [offset] on, reporting the bytes of [data] sent so far to [onBodySent].
    public func uploadTakeoutChunk(
        _ source: TakeoutSource,
        id: String,
        offset: Int64,
        data: Data,
        onBodySent: @escaping @Sendable (Int64) -> Void = { _ in }
    ) async throws -> TakeoutImport {
        try await call(
            .put,
            "\(source.path)/\(id.pathSegment)/archive",
            query: [("offset", String(offset))],
            rawBody: data,
            contentType: "application/octet-stream",
            onBodySent: onBodySent
        )
    }

    /// Stops the import at any stage. Activities already imported stay.
    public func cancelTakeoutImport(_ source: TakeoutSource, id: String) async throws {
        try await send(.post, "\(source.path)/\(id.pathSegment)/cancel")
    }
}

/// Reads pieces of a file of any size without loading it whole.
public final class TakeoutFileReader: @unchecked Sendable {
    public let size: Int64
    private let handle: FileHandle
    private let lock = NSLock()

    public init(url: URL) throws {
        handle = try FileHandle(forReadingFrom: url)
        do {
            size = try Int64(handle.seekToEnd())
        } catch {
            try? handle.close()
            throw error
        }
    }

    deinit { try? handle.close() }

    /// Exactly the bytes of [range]. Throws when the file ends early, as when it changed since it was picked.
    public func read(_ range: Range<Int64>) throws -> Data {
        try lock.withLock {
            try handle.seek(toOffset: UInt64(range.lowerBound))
            var data = Data()
            let wanted = Int(range.count)
            while data.count < wanted {
                guard let piece = try handle.read(upToCount: wanted - data.count), !piece.isEmpty else { break }
                data.append(piece)
            }
            guard data.count == wanted else { throw KondisError("The file ended after \(range.lowerBound + Int64(data.count)) bytes") }
            return data
        }
    }
}

/// What happens while a file uploads: [State] is what the server says about the upload.
public enum ChunkUploadEvent<State: Hashable & Sendable>: Hashable, Sendable {
    /// The server answered with the upload's state.
    case updated(State)
    /// Bytes of the file sent so far, counting the piece on its way.
    case sent(Int64)
    /// A request failed and goes again after [delay] seconds.
    case retrying(delay: TimeInterval, reason: String)
}

public typealias TakeoutUploadEvent = ChunkUploadEvent<TakeoutImport>

/// Sends an archive to an import in order, one chunk per request: see [uploadInChunks].
public struct TakeoutUploader: Sendable {
    /// The endpoints the import belongs to.
    public var source: TakeoutSource
    /// The API with the session's current credentials, asked for before each request: a gateway token may
    /// expire during an upload that takes hours.
    public var api: @Sendable () async throws -> KondisAPI
    public var sleep: @Sendable (TimeInterval) async throws -> Void

    public init(
        source: TakeoutSource,
        api: @escaping @Sendable () async throws -> KondisAPI,
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { seconds in
            try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        }
    ) {
        self.source = source
        self.api = api
        self.sleep = sleep
    }

    /// Uploads the rest of [start]'s archive with the bytes [read] returns for each range, and returns the import
    /// once the server has all of it (or it stopped receiving, as when it was cancelled elsewhere).
    public func upload(
        _ start: TakeoutImport,
        read: @escaping @Sendable (Range<Int64>) throws -> Data,
        onEvent: @escaping @Sendable (TakeoutUploadEvent) async -> Void
    ) async throws -> TakeoutImport {
        try await uploadInChunks(start, read: read, sleep: sleep, onEvent: onEvent) { item in
            guard let archive = item.archive else { throw KondisError("The server did not describe the archive") }
            guard item.status == .receiving, archive.received < archive.size else { return nil }
            return takeoutChunkRange(offset: archive.received, size: archive.size, chunkSize: archive.chunkSize)
        } refresh: { item in
            try await api().takeoutImport(source, id: item.importId)
        } send: { item, offset, data, onBodySent in
            try await api().uploadTakeoutChunk(source, id: item.importId, offset: offset, data: data, onBodySent: onBodySent)
        }
    }
}

/// Sends the chunks the server does not have yet, one per request: [nextChunk] is the range that goes next, or nil
/// once the server wants no more, and [read] returns its bytes. A network error or 5xx retries after a growing
/// pause, and a 409 (or a few failures in a row) asks the server, with [refresh], where the upload stands and
/// continues from there. Returns the server's last answer.
func uploadInChunks<State: Hashable & Sendable>(
    _ start: State,
    read: (Range<Int64>) throws -> Data,
    sleep: (TimeInterval) async throws -> Void,
    onEvent: @escaping @Sendable (ChunkUploadEvent<State>) async -> Void,
    nextChunk: (State) throws -> Range<Int64>?,
    refresh: (State) async throws -> State,
    send: (State, _ offset: Int64, Data, _ onBodySent: @escaping @Sendable (Int64) -> Void) async throws -> State
) async throws -> State {
    /// Failures in a row after which the server is asked how much it has.
    let failuresBeforeRefresh = 3
    /// 409s in a row after which the upload gives up: the server and the client disagree for good.
    let maxConflicts = 5
    /// Firewall refusals of one chunk after which the upload gives up: the same bytes keep matching a rule.
    let maxFirewallBlocks = 3
    var current = start
    var failures = 0
    var conflicts = 0
    var blocks = 0
    var mustRefresh = false
    while true {
        try Task.checkCancellation()
        do {
            if mustRefresh {
                current = try await refresh(current)
                mustRefresh = false
                await onEvent(.updated(current))
            }
            guard let range = try nextChunk(current) else { return current }
            let data = try read(range)
            let offset = range.lowerBound
            let length = Int64(data.count)
            current = try await send(current, offset, data) { sent in
                Task { await onEvent(.sent(offset + min(sent, length))) }
            }
            failures = 0
            conflicts = 0
            blocks = 0
            await onEvent(.updated(current))
        } catch {
            if isCancellation(error) { throw error }
            if isHTTPStatus(error, [409]) {
                conflicts += 1
                if conflicts > maxConflicts { throw error }
                mustRefresh = true
                continue
            }
            if let block = takeoutFirewallBlock(error) {
                blocks += 1
                if blocks >= maxFirewallBlocks { throw block }
            } else if !takeoutErrorIsTransient(error) {
                throw error
            }
            failures += 1
            let delay = takeoutRetryDelay(attempt: failures)
            await onEvent(.retrying(delay: delay, reason: errorReason(error)))
            try await sleep(delay)
            if failures >= failuresBeforeRefresh { mustRefresh = true }
        }
    }
}

/// The byte range of the chunk that starts at [offset]: [chunkSize] bytes, or what is left of the file.
public func takeoutChunkRange(offset: Int64, size: Int64, chunkSize: Int64) -> Range<Int64> {
    let start = min(max(0, offset), size)
    return start ..< min(size, start + max(1, chunkSize))
}

/// A firewall in front of the server (Cloudflare's WAF) refused a chunk with an HTML page of its own: compressed
/// bytes can match an attack signature by chance. [ray] is the Cloudflare Ray ID that lets an administrator find
/// the rule that fired.
public struct TakeoutFirewallBlock: Error, LocalizedError, Hashable, Sendable {
    public var ray: String?

    public var errorDescription: String? { ray.map { "Cloudflare Ray ID \($0)" } ?? "Blocked by a firewall" }
}

/// The firewall refusal [error] is, if it is one: a 403 whose body is a page rather than the server's JSON.
public func takeoutFirewallBlock(_ error: Error) -> TakeoutFirewallBlock? {
    guard let http = error as? HTTPError, http.status == 403 else { return nil }
    let start = String(decoding: http.body.prefix(256), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    guard start.hasPrefix("<") else { return nil }
    return TakeoutFirewallBlock(ray: http.header("cf-ray"))
}

/// The pause before retry [attempt] (1, 2, 3 …): 1 s, 2 s, 4 s … up to 30 s.
public func takeoutRetryDelay(attempt: Int) -> TimeInterval {
    let exponent = max(0, min(attempt - 1, 5))
    return min(30, TimeInterval(1 << exponent))
}

/// Whether [error] may pass if the request goes again: no connection, a timeout or the server failing (5xx,
/// 408, 429). A refusal such as 400, 401 or 404 does not.
public func takeoutErrorIsTransient(_ error: Error) -> Bool {
    if isCancellation(error) { return false }
    if let http = error as? HTTPError { return http.status >= 500 || http.status == 408 || http.status == 429 }
    return error is URLError
}
