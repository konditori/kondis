import Foundation

/// What happens while a video uploads and converts.
public typealias VideoUploadEvent = ChunkUploadEvent<ActivityVideoUpload>

/// Sends a video to the server in order, one chunk per request, then follows its conversion until it is ready or
/// failed. See [uploadInChunks] for what happens to a chunk that fails.
public struct VideoUploader: Sendable {
    /// The API with the session's current credentials, asked for before each request: a gateway token may
    /// expire during a long upload.
    public var api: @Sendable () async throws -> KondisAPI
    /// Failed status checks in a row, while the server converts, after which the wait gives up.
    private let maxPollFailures = 10
    public var sleep: @Sendable (TimeInterval) async throws -> Void

    public init(
        api: @escaping @Sendable () async throws -> KondisAPI,
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { seconds in
            try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        }
    ) {
        self.api = api
        self.sleep = sleep
    }

    /// Uploads the rest of [start]'s file and waits for the server to convert it. Returns the video's last state,
    /// ready or failed.
    public func run(
        activityId: String,
        _ start: ActivityVideoUpload,
        read: @escaping @Sendable (Range<Int64>) throws -> Data,
        onEvent: @escaping @Sendable (VideoUploadEvent) async -> Void
    ) async throws -> ActivityVideoUpload {
        let uploaded = try await upload(activityId: activityId, start, read: read, onEvent: onEvent)
        return try await waitUntilProcessed(activityId: activityId, uploaded, onEvent: onEvent)
    }

    /// Sends the chunks the server does not have yet with the bytes [read] returns for each range, and returns
    /// the video once the server has the whole file (or stopped taking chunks).
    public func upload(
        activityId: String,
        _ start: ActivityVideoUpload,
        read: @escaping @Sendable (Range<Int64>) throws -> Data,
        onEvent: @escaping @Sendable (VideoUploadEvent) async -> Void
    ) async throws -> ActivityVideoUpload {
        try await uploadInChunks(start, read: read, sleep: sleep, onEvent: onEvent) { video in
            guard video.needsChunks else { return nil }
            let upload = video.upload
            return takeoutChunkRange(offset: upload.received, size: upload.size, chunkSize: upload.chunkSize)
        } refresh: { video in
            try await api().activityVideo(activityId: activityId, videoId: video.video.id)
        } send: { video, offset, data, onBodySent in
            try await api().uploadActivityVideoChunk(
                activityId: activityId, videoId: video.video.id, offset: offset, data: data, onBodySent: onBodySent
            )
        }
    }

    /// Asks the server about the video every few seconds until its conversion is ready or failed, and returns
    /// that last state. Checks slow down while nothing changes; a failed check is tried again after a pause.
    public func waitUntilProcessed(
        activityId: String,
        _ start: ActivityVideoUpload,
        onEvent: @escaping @Sendable (VideoUploadEvent) async -> Void
    ) async throws -> ActivityVideoUpload {
        var current = start
        var delay: TimeInterval?
        var failures = 0
        while !VideoStatus.isFinished(current.video.status) {
            try Task.checkCancellation()
            let pause = videoPollDelay(after: delay)
            delay = pause
            try await sleep(pause)
            do {
                let next = try await api().activityVideo(activityId: activityId, videoId: current.video.id)
                failures = 0
                if next != current {
                    delay = nil
                    current = next
                    await onEvent(.updated(current))
                }
            } catch {
                if isCancellation(error) { throw error }
                guard takeoutErrorIsTransient(error) else { throw error }
                failures += 1
                if failures >= maxPollFailures { throw error }
                let retry = takeoutRetryDelay(attempt: failures)
                await onEvent(.retrying(delay: retry, reason: errorReason(error)))
                try await sleep(retry)
            }
        }
        return current
    }
}

/// The pause before the next check of a converting video: 2 s at first and after a change, then half again as long
/// as the [previous] one, up to 10 s. Conversion takes minutes, so the checks need not be quicker.
func videoPollDelay(after previous: TimeInterval?) -> TimeInterval {
    guard let previous else { return 2 }
    return min(10, max(2, previous * 1.5))
}
