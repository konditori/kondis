import Foundation
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// What happens while a video uploads and converts.
public enum VideoUploadEvent: Hashable, Sendable {
    /// The server answered with the video's state.
    case updated(ActivityVideoUpload)
    /// Bytes of the file sent so far, counting the piece on its way.
    case sent(Int64)
    /// A request failed and goes again after [delay] seconds.
    case retrying(delay: TimeInterval, reason: String)
}

/// Sends a video to the server in order, one chunk per request, then follows its conversion until it is ready or
/// failed. It behaves as [TakeoutUploader] does: a network error or 5xx retries after a growing pause, and a 409
/// (or a few failures in a row) asks the server where the upload stands and continues from there.
public struct VideoUploader: Sendable {
    /// The API with the session's current credentials, asked for before each request: a gateway token may
    /// expire during a long upload.
    public var api: @Sendable () async throws -> KondisAPI
    /// Failures in a row after which the server is asked how much it has.
    public var failuresBeforeRefresh: Int
    /// 409s in a row after which the upload gives up.
    public var maxConflicts: Int
    /// Firewall refusals of one chunk after which the upload gives up.
    public var maxFirewallBlocks: Int
    /// Failed status checks in a row, while the server converts, after which the wait gives up.
    public var maxPollFailures: Int
    public var sleep: @Sendable (TimeInterval) async throws -> Void

    public init(
        api: @escaping @Sendable () async throws -> KondisAPI,
        failuresBeforeRefresh: Int = 3,
        maxConflicts: Int = 5,
        maxFirewallBlocks: Int = 3,
        maxPollFailures: Int = 10,
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { seconds in
            try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        }
    ) {
        self.api = api
        self.failuresBeforeRefresh = failuresBeforeRefresh
        self.maxConflicts = maxConflicts
        self.maxFirewallBlocks = maxFirewallBlocks
        self.maxPollFailures = maxPollFailures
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
        var current = start
        let videoId = start.video.id
        var failures = 0
        var conflicts = 0
        var blocks = 0
        var refresh = false
        while true {
            try Task.checkCancellation()
            do {
                if refresh {
                    current = try await api().activityVideo(activityId: activityId, videoId: videoId)
                    refresh = false
                    await onEvent(.updated(current))
                }
                guard current.needsChunks else { return current }
                let range = takeoutChunkRange(
                    offset: current.upload.received,
                    size: current.upload.size,
                    chunkSize: current.upload.chunkSize
                )
                let data = try read(range)
                let offset = range.lowerBound
                let length = Int64(data.count)
                current = try await api().uploadActivityVideoChunk(
                    activityId: activityId,
                    videoId: videoId,
                    offset: offset,
                    data: data
                ) { sent in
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
                    refresh = true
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
                if failures >= failuresBeforeRefresh { refresh = true }
            }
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
            let pause = videoPollDelay(after: delay, changed: false)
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

/// The pause before the next check of a converting video: 2 s after a change, then half again as long each time
/// nothing changed, up to 10 s. Conversion takes minutes, so the checks need not be quicker.
public func videoPollDelay(after previous: TimeInterval?, changed: Bool) -> TimeInterval {
    guard let previous, !changed else { return 2 }
    return min(10, max(2, previous * 1.5))
}
