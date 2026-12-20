import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

// Activity videos: they sit among the activity's photos (an `ActivityImage` of kind "video"), but upload in
// resumable chunks and are converted on the server before they show. The flow is the one the server's
// activity video contract describes for the web, Android and iOS clients.

/// What `GET capabilities` says about videos under `uploads.video`.
public struct VideoUploadCapabilities: Codable, Hashable, Sendable {
    /// False when the server has no video processor: the app offers photos only.
    public var enabled: Bool
    /// The largest video file the server accepts.
    public var maxBytes: Int64?
    /// Every chunk but the last is this size.
    public var chunkBytes: Int64?
    /// Longer videos fail processing.
    public var maxDurationSeconds: Int?

    public init(enabled: Bool, maxBytes: Int64? = nil, chunkBytes: Int64? = nil, maxDurationSeconds: Int? = nil) {
        self.enabled = enabled
        self.maxBytes = maxBytes
        self.chunkBytes = chunkBytes
        self.maxDurationSeconds = maxDurationSeconds
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try c.decode(.enabled, or: false)
        maxBytes = try c.decodeIfPresent(Int64.self, forKey: .maxBytes)
        chunkBytes = try c.decodeIfPresent(Int64.self, forKey: .chunkBytes)
        maxDurationSeconds = try c.decodeIfPresent(Int.self, forKey: .maxDurationSeconds)
    }
}

/// The body of `POST activities/{id}/videos`.
public struct ActivityVideoCreateRequest: Codable, Hashable, Sendable {
    public var filename: String
    public var size: Int64
    public var caption: String?

    public init(filename: String, size: Int64, caption: String? = nil) {
        self.filename = filename
        self.size = size
        self.caption = caption
    }
}

/// How much of a video's file the server has: [received] of [size] bytes, sent in pieces of [chunkSize] bytes
/// (the last one shorter).
public struct VideoUploadProgress: Codable, Hashable, Sendable {
    public var size: Int64
    public var received: Int64
    public var chunkSize: Int64

    public init(size: Int64, received: Int64, chunkSize: Int64) {
        self.size = size
        self.received = received
        self.chunkSize = chunkSize
    }
}

/// A video being uploaded or processed, as the server's video endpoints answer.
public struct ActivityVideoUpload: Codable, Hashable, Sendable {
    public var video: ActivityImage
    public var upload: VideoUploadProgress

    public init(video: ActivityImage, upload: VideoUploadProgress) {
        self.video = video
        self.upload = upload
    }

    /// The server still takes chunks and does not have them all.
    public var needsChunks: Bool { video.status == VideoStatus.uploading && upload.received < upload.size }
}

/// The statuses a video passes through.
public enum VideoStatus {
    public static let uploading = "uploading"
    public static let pending = "pending"
    public static let processing = "processing"
    public static let ready = "ready"
    public static let failed = "failed"

    /// Nothing more happens to a video in [status] without the owner.
    public static func isFinished(_ status: String) -> Bool { status == ready || status == failed }
}

extension KondisAPI {

    // MARK: Activity videos

    /// Starts the upload of a video file of [size] bytes named [filename] to an activity. The server answers
    /// with the video (status `uploading`) and where its upload stands.
    public func createActivityVideo(
        activityId: String,
        filename: String,
        size: Int64,
        caption: String? = nil
    ) async throws -> ActivityVideoUpload {
        try await call(
            .post,
            "activities/\(activityId.pathSegment)/videos",
            body: ActivityVideoCreateRequest(filename: filename, size: size, caption: caption)
        )
    }

    /// Sends the video's bytes from [offset] on, reporting the bytes of [data] sent so far to [onBodySent].
    public func uploadActivityVideoChunk(
        activityId: String,
        videoId: String,
        offset: Int64,
        data: Data,
        onBodySent: @escaping @Sendable (Int64) -> Void = { _ in }
    ) async throws -> ActivityVideoUpload {
        try await call(
            .put,
            "activities/\(activityId.pathSegment)/videos/\(videoId.pathSegment)/upload",
            query: [("offset", String(offset))],
            rawBody: data,
            contentType: "application/octet-stream",
            onBodySent: onBodySent
        )
    }

    /// Where the video's upload and processing stand. Only its owner may ask.
    public func activityVideo(activityId: String, videoId: String) async throws -> ActivityVideoUpload {
        try await call(.get, "activities/\(activityId.pathSegment)/videos/\(videoId.pathSegment)")
    }
}

/// The file extensions the server takes as videos (`capabilities.uploads.videoExtensions`).
public let uploadableVideoExtensions: Set<String> = ["mp4", "mov", "avi", "m4v", "webm"]

/// The name a picked video goes to the server under: its own extension when the server takes it, else `.mov`,
/// what the photo library hands over.
public func videoUploadFileName(fileExtension: String?, stamp: Int, index: Int) -> String {
    let lowered = (fileExtension ?? "").lowercased()
    let ext = uploadableVideoExtensions.contains(lowered) ? lowered : "mov"
    return "video-\(stamp)-\(index + 1).\(ext)"
}

/// Why a picked video cannot be uploaded before anything is sent.
public enum VideoPickProblem: Hashable, Sendable {
    /// The server has videos turned off (or is too old to have them).
    case notSupported
    /// The file is larger than [maxBytes].
    case tooLarge(maxBytes: Int64)
}

/// What stops a video of [size] bytes from going to a server with [capabilities], if anything.
public func videoPickProblem(size: Int64, capabilities: VideoUploadCapabilities?) -> VideoPickProblem? {
    guard let capabilities, capabilities.enabled else { return .notSupported }
    if let maxBytes = capabilities.maxBytes, size > maxBytes { return .tooLarge(maxBytes: maxBytes) }
    return nil
}

/// A video's length as a player shows it: "0:07", "12:34", or "1:02:03" past an hour. Nil without a length.
public func formatVideoDuration(milliseconds: Int64?) -> String? {
    guard let milliseconds, milliseconds >= 0 else { return nil }
    // A clip shorter than a second still shows 0:01, as on the web and Android.
    let total = milliseconds > 0 ? max(1, (milliseconds + 500) / 1000) : 0
    let hours = total / 3600
    let minutes = (total % 3600) / 60
    let seconds = total % 60
    func twoDigits(_ value: Int64) -> String { value < 10 ? "0\(value)" : "\(value)" }
    if hours > 0 { return "\(hours):\(twoDigits(minutes)):\(twoDigits(seconds))" }
    return "\(minutes):\(twoDigits(seconds))"
}

/// The server's reason a video failed, when it is short enough to read under the failure message; a stack
/// trace or a converter's log stays out of the way.
public func videoFailureDetail(_ error: String?) -> String? {
    guard let text = error?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty, text.count <= 120,
          !text.contains("\n")
    else { return nil }
    return text
}

/// Where one video the athlete added on this device stands, from picking to ready.
public enum VideoUploadPhase: Hashable, Sendable {
    /// The file is being copied out of the photo library or the upload is being started.
    case preparing
    /// [sent] of [size] bytes have gone to the server.
    case uploading(sent: Int64, size: Int64)
    /// The server has the file and converts it; [progress] is 0…1 once it says.
    case processing(progress: Double?)
    /// The video shows on the activity.
    case ready
    /// The server could not convert the video; [detail] is its reason when short enough to show.
    case processingFailed(detail: String?)
    /// The file did not reach the server; [reason] is why, for the owner.
    case uploadFailed(reason: String?)

    /// The phase the server's answer puts the video in.
    public init(_ upload: ActivityVideoUpload) {
        switch upload.video.status {
        case VideoStatus.uploading:
            self = .uploading(sent: upload.upload.received, size: upload.upload.size)
        case VideoStatus.ready:
            self = .ready
        case VideoStatus.failed:
            self = .processingFailed(detail: videoFailureDetail(upload.video.error))
        case VideoStatus.processing:
            self = .processing(progress: upload.video.progress.map { min(1, max(0, $0)) })
        default:
            self = .processing(progress: nil)
        }
    }

    /// The phase after [event]. Bytes on their way move an upload on but never back.
    public func applying(_ event: VideoUploadEvent) -> VideoUploadPhase {
        switch event {
        case let .updated(upload):
            return VideoUploadPhase(upload)
        case let .sent(bytes):
            guard case let .uploading(sent, size) = self else { return self }
            return .uploading(sent: min(size, max(sent, bytes)), size: size)
        case .retrying:
            return self
        }
    }

    /// How full the progress bar is, 0…1; nil while there is no measure (a shimmer shows instead).
    public var fraction: Double? {
        switch self {
        case let .uploading(sent, size): size > 0 ? min(1, max(0, Double(sent) / Double(size))) : 0
        case let .processing(progress): progress
        case .preparing, .ready, .processingFailed, .uploadFailed: nil
        }
    }

    /// The whole percent of [fraction] the status line reads: it reaches 100 only when all of it is done.
    public var percent: Int? { fraction.map { Int(($0 * 100).rounded(.down)) } }

    public var isFailed: Bool {
        switch self {
        case .processingFailed, .uploadFailed: true
        default: false
        }
    }
}
