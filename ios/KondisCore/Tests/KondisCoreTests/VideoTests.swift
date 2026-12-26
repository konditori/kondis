import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

private func videoJSON(
    status: String,
    received: Int64 = 0,
    size: Int64 = 100,
    chunkSize: Int64 = 40,
    progress: Double? = nil,
    error: String? = nil
) -> String {
    let progressJSON = progress.map { "\($0)" } ?? "null"
    let errorJSON = error.map { "\"\($0)\"" } ?? "null"
    let ready = status == "ready"
    return """
    {"video":{"id":"v1","kind":"video","caption":null,"sortOrder":3,"width":\(ready ? "1920" : "null"),
     "height":\(ready ? "1080" : "null"),"durationMs":\(ready ? "83000" : "null"),"status":"\(status)",
     "progress":\(progressJSON),"error":\(errorJSON),
     "thumbnail":"/api/v1/activity-images/v1/thumbnail","preview":"/api/v1/activity-images/v1/preview",
     "original":"/api/v1/activity-images/v1/original","video":\(ready ? "\"/api/v1/activity-images/v1/video\"" : "null")},
     "upload":{"size":\(size),"received":\(received),"chunkSize":\(chunkSize)}}
    """
}

private func videoUpload(_ status: String, received: Int64 = 0) throws -> ActivityVideoUpload {
    try KondisJSON.decoder().decode(ActivityVideoUpload.self, from: Data(videoJSON(status: status, received: received).utf8))
}

struct ActivityVideoModelTests {
    @Test func aVideoDecodesWithItsNewFields() throws {
        let upload = try KondisJSON.decoder().decode(
            ActivityVideoUpload.self,
            from: Data(videoJSON(status: "ready", received: 100).utf8)
        )
        #expect(upload.video.isVideo)
        #expect(upload.video.durationMs == 83000)
        #expect(upload.video.video == "/api/v1/activity-images/v1/video")
        #expect(upload.upload == VideoUploadProgress(size: 100, received: 100, chunkSize: 40))
        #expect(!upload.needsChunks)
    }

    @Test func anOlderPhotoIsAnImage() throws {
        let image = try KondisJSON.decoder().decode(
            ActivityImage.self,
            from: Data(#"{"id":"i1","status":"ready","preview":"/p"}"#.utf8)
        )
        #expect(image.kind == "image")
        #expect(!image.isVideo)
        #expect(image.durationMs == nil && image.video == nil && image.progress == nil && image.error == nil)
    }

    @Test(arguments: [#""/m""#, "null"])
    func aPhotoWithASizeThisAppDoesNotKnowReadsAsBefore(medium: String) throws {
        let image = try KondisJSON.decoder().decode(
            ActivityImage.self,
            from: Data(#"{"id":"i1","kind":"image","status":"ready","medium":\#(medium),"preview":"/p"}"#.utf8)
        )
        #expect(image == ActivityImage(id: "i1", preview: "/p"))
    }

    @Test func aCachedVideoSurvivesTheRoundTrip() throws {
        let video = ActivityImage(id: "v1", kind: "video", durationMs: 5000, thumbnail: "/t", preview: "/p", video: "/v")
        let data = try KondisJSON.encoder().encode(video)
        #expect(try KondisJSON.decoder().decode(ActivityImage.self, from: data) == video)
    }

    @Test func aVideoNeverShowsItsOriginalAsAnImage() {
        let video = ActivityImage(id: "v1", kind: "video", original: "/o", video: "/v")
        #expect(ActivityDetailRules.displayPath(video) == nil)
        #expect(ActivityDetailRules.thumbnailPath(video) == nil)
        #expect(slidePath(video) == nil)
        #expect(ActivityDetailRules.videoPath(video) == "/v")
        let poster = ActivityImage(id: "v2", kind: "video", thumbnail: "/t", preview: "/p", original: "/o")
        #expect(ActivityDetailRules.displayPath(poster) == "/p")
        #expect(ActivityDetailRules.thumbnailPath(poster) == "/t")
        let photo = ActivityImage(id: "i1", original: "/o", video: "/v")
        #expect(ActivityDetailRules.displayPath(photo) == "/o")
        #expect(ActivityDetailRules.videoPath(photo) == nil)
    }

    @Test func capabilitiesSayWhetherVideosGo() throws {
        let json = """
        {"uploads":{"limits":{"takeoutArchiveBytes":10},
         "video":{"enabled":true,"maxBytes":4294967296,"chunkBytes":16777216,"maxDurationSeconds":1800}}}
        """
        let capabilities = try KondisJSON.decoder().decode(UploadCapabilitiesResponse.self, from: Data(json.utf8))
        #expect(capabilities.acceptsVideos)
        #expect(capabilities.takeoutArchiveBytes == 10)
        #expect(capabilities.video == VideoUploadCapabilities(
            enabled: true,
            maxBytes: 4_294_967_296,
            chunkBytes: 16_777_216,
            maxDurationSeconds: 1800
        ))
        let older = try KondisJSON.decoder().decode(UploadCapabilitiesResponse.self, from: Data(#"{"uploads":{}}"#.utf8))
        #expect(!older.acceptsVideos)
        let off = try KondisJSON.decoder().decode(
            UploadCapabilitiesResponse.self,
            from: Data(#"{"uploads":{"video":{"enabled":false}}}"#.utf8)
        )
        #expect(!off.acceptsVideos)
        let odd = try KondisJSON.decoder().decode(
            UploadCapabilitiesResponse.self,
            from: Data(#"{"uploads":{"video":"yes","limits":{"takeoutArchiveBytes":5}}}"#.utf8)
        )
        #expect(odd.video == nil)
        #expect(odd.takeoutArchiveBytes == 5)
    }

    @Test func aPickedVideoIsCheckedAgainstTheServer() {
        let capabilities = VideoUploadCapabilities(enabled: true, maxBytes: 1000)
        #expect(videoPickProblem(size: 1000, capabilities: capabilities) == nil)
        #expect(videoPickProblem(size: 1001, capabilities: capabilities) == .tooLarge(maxBytes: 1000))
        #expect(videoPickProblem(size: 1, capabilities: nil) == .notSupported)
        #expect(videoPickProblem(size: 1, capabilities: VideoUploadCapabilities(enabled: false)) == .notSupported)
        #expect(videoPickProblem(size: .max, capabilities: VideoUploadCapabilities(enabled: true)) == nil)
    }

    @Test func fileNamesKeepAVideoExtension() {
        #expect(videoUploadFileName(fileExtension: "MOV", stamp: 7, index: 0) == "video-7-1.mov")
        #expect(videoUploadFileName(fileExtension: "mp4", stamp: 7, index: 2) == "video-7-3.mp4")
        #expect(videoUploadFileName(fileExtension: "3gp", stamp: 7, index: 0) == "video-7-1.mov")
        #expect(videoUploadFileName(fileExtension: nil, stamp: 7, index: 0) == "video-7-1.mov")
    }

    @Test func durationsReadAsAPlayerShowsThem() {
        #expect(formatVideoDuration(milliseconds: nil) == nil)
        #expect(formatVideoDuration(milliseconds: -1) == nil)
        #expect(formatVideoDuration(milliseconds: 0) == "0:00")
        #expect(formatVideoDuration(milliseconds: 300) == "0:01")
        #expect(formatVideoDuration(milliseconds: 7400) == "0:07")
        #expect(formatVideoDuration(milliseconds: 7500) == "0:08")
        #expect(formatVideoDuration(milliseconds: 83000) == "1:23")
        #expect(formatVideoDuration(milliseconds: 754_000) == "12:34")
        #expect(formatVideoDuration(milliseconds: 3_599_000) == "59:59")
        #expect(formatVideoDuration(milliseconds: 3_723_000) == "1:02:03")
        #expect(formatVideoDuration(milliseconds: 36_000_000) == "10:00:00")
    }

    @Test func onlyShortReasonsShowUnderAFailure() {
        #expect(videoFailureDetail("The video is longer than 30 minutes") == "The video is longer than 30 minutes")
        #expect(videoFailureDetail("  ") == nil)
        #expect(videoFailureDetail(nil) == nil)
        #expect(videoFailureDetail("ffmpeg exited with code 1\nStack: …") == nil)
        #expect(videoFailureDetail(String(repeating: "x", count: 121)) == nil)
    }
}

struct VideoUploadPhaseTests {
    @Test func theServersStatusSetsThePhase() throws {
        #expect(VideoUploadPhase(try videoUpload("uploading", received: 40)) == .uploading(sent: 40, size: 100))
        #expect(VideoUploadPhase(try videoUpload("pending", received: 100)) == .processing(progress: nil))
        #expect(VideoUploadPhase(try videoUpload("ready", received: 100)) == .ready)
        let processing = try KondisJSON.decoder().decode(
            ActivityVideoUpload.self,
            from: Data(videoJSON(status: "processing", received: 100, progress: 0.42).utf8)
        )
        #expect(VideoUploadPhase(processing) == .processing(progress: 0.42))
        let failed = try KondisJSON.decoder().decode(
            ActivityVideoUpload.self,
            from: Data(videoJSON(status: "failed", received: 100, error: "Too long").utf8)
        )
        #expect(VideoUploadPhase(failed) == .processingFailed(detail: "Too long"))
        #expect(VideoUploadPhase(failed).isFailed)
    }

    @Test func bytesInFlightMoveTheBarButNeverBack() throws {
        let phase = VideoUploadPhase.uploading(sent: 40, size: 100)
        #expect(phase.applying(.sent(55)) == .uploading(sent: 55, size: 100))
        #expect(phase.applying(.sent(10)) == phase)
        #expect(phase.applying(.sent(500)) == .uploading(sent: 100, size: 100))
        #expect(phase.applying(.retrying(delay: 1, reason: "")) == phase)
        #expect(VideoUploadPhase.processing(progress: nil).applying(.sent(50)) == .processing(progress: nil))
        #expect(phase.applying(.updated(try videoUpload("pending", received: 100))) == .processing(progress: nil))
    }

    @Test func percentsRoundDownAndUnknownsHaveNone() {
        #expect(VideoUploadPhase.uploading(sent: 999, size: 1000).percent == 99)
        #expect(VideoUploadPhase.uploading(sent: 1000, size: 1000).percent == 100)
        #expect(VideoUploadPhase.uploading(sent: 0, size: 0).fraction == 0)
        #expect(VideoUploadPhase.processing(progress: 0.426).percent == 42)
        #expect(VideoUploadPhase.processing(progress: nil).fraction == nil)
        #expect(VideoUploadPhase.preparing.fraction == nil)
        #expect(VideoUploadPhase.uploadFailed(reason: nil).isFailed)
        #expect(!VideoUploadPhase.ready.isFailed)
    }

    @Test func pollingSlowsWhileNothingChanges() {
        #expect(videoPollDelay(after: nil, changed: false) == 2)
        #expect(videoPollDelay(after: 2, changed: false) == 3)
        #expect(videoPollDelay(after: 8, changed: false) == 10)
        #expect(videoPollDelay(after: 10, changed: true) == 2)
    }
}

struct ActivityVideoEndpointTests {
    @Test func createSendsNameAndSize() async throws {
        let transport = FakeTransport()
        transport.status = 201
        transport.body = Data(videoJSON(status: "uploading").utf8)
        let api = try KondisAPI(root: "https://kondis.example", accessToken: "tok", transport: transport)
        let created = try await api.createActivityVideo(activityId: "a 1", filename: "run.mov", size: 100)
        #expect(created.video.status == "uploading")
        #expect(created.upload.chunkSize == 40)
        let request = try #require(transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://kondis.example/api/v1/activities/a%201/videos")
        #expect(String(decoding: request.httpBody ?? Data(), as: UTF8.self) == #"{"filename":"run.mov","size":100}"#)
        #expect(request.value(forHTTPHeaderField: "X-Kondis-Authorization") == "Bearer tok")
    }

    @Test func chunksAreSentRawAtTheirOffset() async throws {
        let transport = FakeTransport()
        transport.body = Data(videoJSON(status: "uploading", received: 43).utf8)
        let api = try KondisAPI(root: "https://kondis.example", accessToken: "tok", externalAccessToken: "gw", transport: transport)
        _ = try await api.uploadActivityVideoChunk(activityId: "a1", videoId: "v1", offset: 40, data: Data([1, 2, 3]))
        let request = try #require(transport.requests.first)
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.absoluteString == "https://kondis.example/api/v1/activities/a1/videos/v1/upload?offset=40")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/octet-stream")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer gw")
        #expect(request.httpBody == Data([1, 2, 3]))
    }

    @Test func statusAndCapabilitiesHaveTheirPaths() async throws {
        let transport = FakeTransport()
        transport.body = Data(videoJSON(status: "processing", received: 100, progress: 0.5).utf8)
        let api = try KondisAPI(root: "https://kondis.example", transport: transport)
        let state = try await api.activityVideo(activityId: "a1", videoId: "v1")
        #expect(state.video.progress == 0.5)
        transport.body = Data(#"{"uploads":{"video":{"enabled":true}}}"#.utf8)
        #expect(try await api.uploadCapabilities().acceptsVideos)
        #expect(transport.requests.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" } == [
            "GET /api/v1/activities/a1/videos/v1",
            "GET /api/v1/capabilities",
        ])
    }
}

/// Plays the server's side of a video upload: stores chunks sent at the right offset, answers a resend with the
/// current state and a gap with 409, then reports conversion steps from [conversion] one status check at a time.
private final class VideoServer: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var received: Int64 = 0
    private var stored = Data()
    private var log: [String] = []
    private var steps: [String]
    let size: Int64
    let chunkSize: Int64
    var failing: @Sendable (_ method: String, _ offset: Int64?, _ attempt: Int) -> Error? = { _, _, _ in nil }

    /// [conversion] holds the JSON status of each check after the upload, such as `processing:0.5` or `ready`.
    init(size: Int64, chunkSize: Int64, received: Int64 = 0, conversion: [String] = ["ready"]) {
        self.size = size
        self.chunkSize = chunkSize
        self.received = received
        steps = conversion
    }

    var requests: [String] { lock.withLock { log } }
    var data: Data { lock.withLock { stored } }

    func setReceived(_ value: Int64) { lock.withLock { received = value } }

    private func state(advance: Bool) -> String {
        guard received >= size else { return videoJSON(status: "uploading", received: received, size: size, chunkSize: chunkSize) }
        let step = steps.first ?? "ready"
        if advance, steps.count > 1 { steps.removeFirst() }
        let parts = step.split(separator: ":", maxSplits: 1).map(String.init)
        let status = parts[0]
        let progress = parts.count > 1 && status == "processing" ? Double(parts[1]) : nil
        let error = parts.count > 1 && status == "failed" ? parts[1] : nil
        return videoJSON(status: status, received: received, size: size, chunkSize: chunkSize, progress: progress, error: error)
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let method = request.httpMethod ?? "GET"
        let offset = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
            .queryItems?.first { $0.name == "offset" }?.value.flatMap { Int64($0) }
        let (status, body): (Int, String) = try lock.withLock {
            log.append("\(method) \(request.url!.path)\(offset.map { "?\($0)" } ?? "")")
            let attempt = log.count
            if let error = failing(method, offset, attempt) { throw error }
            guard method == "PUT", let offset else {
                // The first check after the whole file arrived says it is pending.
                return (200, state(advance: true))
            }
            if offset < received { return (200, state(advance: false)) }
            if offset > received { return (409, #"{"message":"Expected offset \#(received)"}"#) }
            let chunk = request.httpBody ?? Data()
            stored.append(chunk)
            received += Int64(chunk.count)
            return (
                200,
                received >= size
                    ? videoJSON(status: "pending", received: received, size: size, chunkSize: chunkSize)
                    : state(advance: false)
            )
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        return (Data(body.utf8), response)
    }
}

private final class VideoEventLog: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [VideoUploadEvent] = []
    private var pauses: [TimeInterval] = []
    func add(_ event: VideoUploadEvent) { lock.withLock { items.append(event) } }
    func sleep(_ seconds: TimeInterval) { lock.withLock { pauses.append(seconds) } }
    var events: [VideoUploadEvent] { lock.withLock { items } }
    var sleeps: [TimeInterval] { lock.withLock { pauses } }
}

struct VideoUploaderTests {
    private let file = Data((0 ..< 100).map { UInt8($0) })

    private func uploader(_ server: VideoServer, log: VideoEventLog = VideoEventLog()) throws -> VideoUploader {
        let api = try KondisAPI(root: "https://kondis.example", accessToken: "tok", transport: server)
        return VideoUploader(api: { api }, sleep: { log.sleep($0) })
    }

    private func read(_ file: Data) -> @Sendable (Range<Int64>) throws -> Data {
        { range in file.subdata(in: Int(range.lowerBound) ..< Int(range.upperBound)) }
    }

    @Test func sendsTheFileInChunksThenFollowsTheConversion() async throws {
        let server = VideoServer(size: 100, chunkSize: 40, conversion: ["pending", "processing:0.5", "ready"])
        let log = VideoEventLog()
        let done = try await uploader(server, log: log)
            .run(activityId: "a1", try videoUpload("uploading"), read: read(file)) { log.add($0) }
        #expect(done.video.status == "ready")
        #expect(done.video.video == "/api/v1/activity-images/v1/video")
        #expect(server.data == file)
        #expect(server.requests == [
            "PUT /api/v1/activities/a1/videos/v1/upload?0",
            "PUT /api/v1/activities/a1/videos/v1/upload?40",
            "PUT /api/v1/activities/a1/videos/v1/upload?80",
            "GET /api/v1/activities/a1/videos/v1",
            "GET /api/v1/activities/a1/videos/v1",
            "GET /api/v1/activities/a1/videos/v1",
        ])
        let phases = log.events.reduce(into: [VideoUploadPhase]()) { phases, event in
            if case let .updated(upload) = event { phases.append(VideoUploadPhase(upload)) }
        }
        #expect(phases == [
            .uploading(sent: 40, size: 100),
            .uploading(sent: 80, size: 100),
            .processing(progress: nil),
            .processing(progress: 0.5),
            .ready,
        ])
        // The unchanged "pending" check slows the next one; a change brings the pace back.
        #expect(log.sleeps == [2, 3, 2])
    }

    @Test func aFailedConversionEndsTheWaitWithItsReason() async throws {
        let server = VideoServer(size: 100, chunkSize: 40, conversion: ["processing:0.1", "failed:Too long"])
        let done = try await uploader(server).run(activityId: "a1", try videoUpload("uploading"), read: read(file)) { _ in }
        #expect(VideoUploadPhase(done) == .processingFailed(detail: "Too long"))
    }

    @Test func anUploadResumesWhereTheServerIs() async throws {
        let server = VideoServer(size: 100, chunkSize: 40)
        server.setReceived(80)
        // The device thinks 40 bytes arrived; the server has 80 (a lost answer) and stores nothing twice.
        let done = try await uploader(server)
            .upload(activityId: "a1", try videoUpload("uploading", received: 40), read: read(file)) { _ in }
        #expect(done.upload.received == 100)
        #expect(server.requests == [
            "PUT /api/v1/activities/a1/videos/v1/upload?40",
            "PUT /api/v1/activities/a1/videos/v1/upload?80",
        ])
        #expect(server.data == file.subdata(in: 80 ..< 100))
    }

    @Test func aGapIsAConflictThatRereadsTheStatus() async throws {
        let server = VideoServer(size: 100, chunkSize: 40)
        let done = try await uploader(server)
            .upload(activityId: "a1", try videoUpload("uploading", received: 40), read: read(file)) { _ in }
        #expect(done.upload.received == 100)
        #expect(server.requests.prefix(3) == [
            "PUT /api/v1/activities/a1/videos/v1/upload?40",
            "GET /api/v1/activities/a1/videos/v1",
            "PUT /api/v1/activities/a1/videos/v1/upload?0",
        ])
        #expect(server.data == file)
    }

    @Test func networkErrorsBackOffThenAskTheServer() async throws {
        let server = VideoServer(size: 100, chunkSize: 40)
        server.failing = { method, offset, attempt in
            method == "PUT" && offset == 40 && attempt <= 5 ? URLError(.networkConnectionLost) : nil
        }
        let log = VideoEventLog()
        let done = try await uploader(server, log: log)
            .upload(activityId: "a1", try videoUpload("uploading"), read: read(file)) { log.add($0) }
        #expect(done.upload.received == 100)
        #expect(server.data == file)
        #expect(log.sleeps == [1, 2, 4])
        #expect(log.events.contains { if case .retrying = $0 { true } else { false } })
        #expect(server.requests.contains("GET /api/v1/activities/a1/videos/v1"))
    }

    @Test func refusalsStopTheUpload() async {
        let server = VideoServer(size: 100, chunkSize: 40)
        server.failing = { _, _, _ in HTTPError(status: 404) }
        await #expect(throws: HTTPError.self) {
            _ = try await uploader(server).upload(activityId: "a1", try videoUpload("uploading"), read: read(file)) { _ in }
        }
        #expect(server.requests.count == 1)
    }

    @Test func endlessConflictsGiveUp() async {
        let server = VideoServer(size: 100, chunkSize: 40)
        server.failing = { method, _, _ in method == "PUT" ? HTTPError(status: 409) : nil }
        await #expect(throws: HTTPError.self) {
            _ = try await uploader(server).upload(activityId: "a1", try videoUpload("uploading"), read: read(file)) { _ in }
        }
        // Six PUTs (the first and five retries), each followed by a status check but the last.
        #expect(server.requests.count(where: { $0.hasPrefix("PUT") }) == 6)
    }

    @Test func aVideoDeletedWhileConvertingEndsTheWait() async {
        let server = VideoServer(size: 100, chunkSize: 40)
        server.failing = { method, _, _ in method == "GET" ? HTTPError(status: 404) : nil }
        await #expect(throws: HTTPError.self) {
            _ = try await uploader(server).run(activityId: "a1", try videoUpload("uploading"), read: read(file)) { _ in }
        }
    }

    @Test func aPassingFailureWhileConvertingIsCheckedAgain() async throws {
        let server = VideoServer(size: 100, chunkSize: 40, conversion: ["ready"])
        // Three chunks go first, so the fourth request is the first status check.
        server.failing = { method, _, attempt in method == "GET" && attempt == 4 ? HTTPError(status: 503) : nil }
        let log = VideoEventLog()
        let done = try await uploader(server, log: log)
            .run(activityId: "a1", try videoUpload("uploading"), read: read(file)) { _ in }
        #expect(done.video.status == "ready")
        #expect(log.sleeps == [2, 1, 3])
    }

    @Test func aVideoThatStoppedTakingChunksSendsNothing() async throws {
        let server = VideoServer(size: 100, chunkSize: 40)
        let done = try await uploader(server).upload(activityId: "a1", try videoUpload("failed", received: 40), read: read(file)) { _ in }
        #expect(done.video.status == "failed")
        #expect(server.requests.isEmpty)
    }

    @Test func chunksComeFromTheFileOnDisk() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("video-\(UUID().uuidString).mov")
        try file.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let reader = try TakeoutFileReader(url: url)
        let server = VideoServer(size: reader.size, chunkSize: 30)
        let start = ActivityVideoUpload(
            video: ActivityImage(id: "v1", kind: "video", status: "uploading"),
            upload: VideoUploadProgress(size: reader.size, received: 0, chunkSize: 30)
        )
        let done = try await uploader(server).upload(activityId: "a1", start, read: { try reader.read($0) }) { _ in }
        #expect(done.upload.received == 100)
        #expect(server.data == file)
    }
}
