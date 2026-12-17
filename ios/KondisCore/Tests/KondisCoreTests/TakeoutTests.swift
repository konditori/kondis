import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

private func takeoutJSON(
    status: String,
    received: Int64 = 0,
    size: Int64 = 100,
    chunkSize: Int64 = 40,
    total: String = "null",
    uploaded: Int = 0,
    processed: Int = 0,
    failed: Int = 0,
    duplicates: Int = 0,
    updatedAt: String = "2026-12-17T10:03:00.000Z"
) -> String {
    """
    {"importId":"imp-1","status":"\(status)",
     "archive":{"name":"export_123.zip","size":\(size),"received":\(received),"chunkSize":\(chunkSize)},
     "total":\(total),"uploaded":\(uploaded),"processed":\(processed),"failed":\(failed),"duplicates":\(duplicates),
     "error":null,"failures":[],"createdAt":"2026-12-17T10:00:00.000Z","updatedAt":"\(updatedAt)"}
    """
}

private func takeout(
    status: String,
    received: Int64 = 0,
    size: Int64 = 100,
    chunkSize: Int64 = 40,
    total: Int? = nil,
    uploaded: Int = 0,
    processed: Int = 0,
    updatedAt: String = "2026-12-17T10:03:00.000Z"
) throws -> TakeoutImport {
    let json = takeoutJSON(
        status: status,
        received: received,
        size: size,
        chunkSize: chunkSize,
        total: total.map(String.init) ?? "null",
        uploaded: uploaded,
        processed: processed,
        updatedAt: updatedAt
    )
    return try KondisJSON.decoder().decode(TakeoutImport.self, from: Data(json.utf8))
}

struct TakeoutModelTests {
    @Test func decodesTheContractsExample() throws {
        let json = """
        {"importId":"uuid","status":"processing",
         "archive":{"name":"export_123.zip","size":734003200,"received":734003200,"chunkSize":16777216},
         "total":812,"uploaded":400,"processed":350,"failed":2,"duplicates":40,"error":null,
         "failures":[{"itemKey":"activity:activities/123.fit.gz","name":"Morning run","error":"Bad file"}],
         "createdAt":"2026-12-17T10:00:00.000Z","updatedAt":"2026-12-17T10:03:00.000Z"}
        """
        let item = try KondisJSON.decoder().decode(TakeoutImport.self, from: Data(json.utf8))
        #expect(item.id == "uuid")
        #expect(item.status == .processing)
        #expect(item.archive == TakeoutArchive(name: "export_123.zip", size: 734_003_200, received: 734_003_200, chunkSize: 16_777_216))
        #expect(item.total == 812)
        #expect(item.imported == 308)
        #expect(item.failures.first?.name == "Morning run")
        #expect(item.failures.first?.id == "activity:activities/123.fit.gz")
    }

    @Test func olderImportsAndUnknownStatusesStillDecode() throws {
        let json = #"{"importId":"old","status":"rebuilding","archive":null,"total":null}"#
        let item = try KondisJSON.decoder().decode(TakeoutImport.self, from: Data(json.utf8))
        #expect(item.archive == nil)
        #expect(item.status == .processing)
        #expect(item.uploaded == 0)
        #expect(item.failures.isEmpty)
    }

    @Test func listsAndCapabilitiesDecode() throws {
        let list = try KondisJSON.decoder().decode(
            TakeoutImportList.self,
            from: Data("{\"imports\":[\(takeoutJSON(status: "completed"))]}".utf8)
        )
        #expect(list.imports.map(\.importId) == ["imp-1"])
        let limits = try KondisJSON.decoder().decode(
            UploadCapabilitiesResponse.self,
            from: Data(#"{"uploads":{"activityExtensions":[],"limits":{"activityFileBytes":1,"takeoutArchiveBytes":5000000000}}}"#.utf8)
        )
        #expect(limits.takeoutArchiveBytes == 5_000_000_000)
        let older = try KondisJSON.decoder().decode(UploadCapabilitiesResponse.self, from: Data(#"{"uploads":{"limits":{}}}"#.utf8))
        #expect(older.takeoutArchiveBytes == nil)
    }

    @Test func finishedStatuses() {
        #expect(TakeoutStatus.allCases.filter(\.isFinished) == [.completed, .failed, .cancelled])
    }
}

struct TakeoutProgressTests {
    @Test func uploadFillsTheFirstFortyPercent() throws {
        let progress = TakeoutProgress(try takeout(status: "receiving", received: 40))
        #expect(progress.current == .upload)
        #expect(progress.percent == 16)
        #expect(progress.steps.map(\.state) == [.active, .pending, .pending, .pending])
        #expect(progress.steps[0].percent == 40)
        #expect(progress.stepNumber == 1)
    }

    @Test func bytesInFlightMoveTheUploadOn() throws {
        let item = try takeout(status: "receiving", received: 40)
        #expect(TakeoutProgress(item, sentBytes: 60).steps[0].fraction == 0.6)
        // The server's figure wins when the device knows less, and the device never claims more than the file.
        #expect(TakeoutProgress(item, sentBytes: 10).steps[0].fraction == 0.4)
        #expect(TakeoutProgress(item, sentBytes: 500).percent == 40)
    }

    @Test func checkingHasNoMeasure() throws {
        let progress = TakeoutProgress(try takeout(status: "scanning", received: 100))
        #expect(progress.percent == 40)
        #expect(progress.steps.map(\.state) == [.done, .active, .pending, .pending])
        #expect(progress.steps[1].fraction == nil)
        #expect(progress.steps[1].percent == nil)
        #expect(progress.stepNumber == 2)
    }

    @Test func unpackingAlsoImports() throws {
        let progress = TakeoutProgress(try takeout(status: "uploading", received: 100, total: 800, uploaded: 400, processed: 80))
        #expect(progress.current == .unpack)
        #expect(progress.percent == 45 + 13)
        #expect(progress.steps.map(\.state) == [.done, .done, .active, .active])
        #expect(progress.steps[2].percent == 50)
        #expect(progress.steps[3].percent == 10)
        #expect(progress.stepNumber == 3)
    }

    @Test func importingFillsTheLastThirtyPercent() throws {
        let progress = TakeoutProgress(try takeout(status: "processing", received: 100, total: 812, uploaded: 812, processed: 350))
        #expect(progress.percent == 70 + 13)
        #expect(progress.steps.map(\.state) == [.done, .done, .done, .active])
        #expect(progress.stepNumber == 4)
    }

    @Test func completedIsAllDone() throws {
        let progress = TakeoutProgress(try takeout(status: "completed", received: 100, total: 3, uploaded: 3, processed: 3))
        #expect(progress.current == nil)
        #expect(progress.percent == 100)
        #expect(progress.steps.allSatisfy { $0.state == .done && $0.fraction == 1 })
    }

    @Test func aStoppedImportShowsWhereItStopped() throws {
        #expect(takeoutStage(try takeout(status: "cancelled", received: 40)) == .upload)
        #expect(takeoutStage(try takeout(status: "failed", received: 100)) == .check)
        #expect(takeoutStage(try takeout(status: "failed", received: 100, total: 10, uploaded: 4)) == .unpack)
        #expect(takeoutStage(try takeout(status: "cancelled", received: 100, total: 10, uploaded: 10)) == .importing)
    }

    @Test func thePercentNeverMovesBackwards() throws {
        let progress = TakeoutProgress(try takeout(status: "scanning", received: 100))
        #expect(progress.percent(after: 38) == 40)
        #expect(progress.percent(after: 44) == 44)
        #expect(progress.percent(after: 400) == 100)
    }

    @Test func stepsAddUpToAHundred() {
        #expect(TakeoutStep.allCases.map(\.weight).reduce(0, +) == 100)
        #expect(TakeoutStep.allCases.map(\.start) == [0, 40, 45, 70])
        #expect(TakeoutStep.allCases.map(\.labelKey) == [
            "takeout_step_upload", "takeout_step_check", "takeout_step_unpack", "takeout_step_import",
        ])
    }
}

struct TakeoutPlanningTests {
    @Test func chunksAreChunkSizeButTheLast() {
        #expect(takeoutChunkRange(offset: 0, size: 100, chunkSize: 40) == 0 ..< 40)
        #expect(takeoutChunkRange(offset: 40, size: 100, chunkSize: 40) == 40 ..< 80)
        #expect(takeoutChunkRange(offset: 80, size: 100, chunkSize: 40) == 80 ..< 100)
        #expect(takeoutChunkRange(offset: 100, size: 100, chunkSize: 40).isEmpty)
    }

    @Test func retriesBackOffToThirtySeconds() {
        #expect((1 ... 7).map(takeoutRetryDelay(attempt:)) == [1, 2, 4, 8, 16, 30, 30])
    }

    @Test func onlyPassingFailuresAreRetried() {
        #expect(takeoutErrorIsTransient(URLError(.networkConnectionLost)))
        #expect(takeoutErrorIsTransient(HTTPError(status: 503)))
        #expect(takeoutErrorIsTransient(HTTPError(status: 429)))
        #expect(!takeoutErrorIsTransient(HTTPError(status: 400)))
        #expect(!takeoutErrorIsTransient(HTTPError(status: 404)))
        #expect(!takeoutErrorIsTransient(URLError(.cancelled)))
        #expect(!takeoutErrorIsTransient(CancellationError()))
    }

    @Test func pollingSlowsWhileNothingChanges() {
        #expect(takeoutPollDelay(after: nil, changed: false) == 1)
        #expect(takeoutPollDelay(after: 1, changed: false) == 1.5)
        #expect(takeoutPollDelay(after: 4, changed: false) == 5)
        #expect(takeoutPollDelay(after: 5, changed: true) == 1)
    }

    @Test func theScreenShowsARunningOrRecentImport() throws {
        let now = try #require(KondisDate.parse("2026-12-17T11:00:00.000Z"))
        let running = try takeout(status: "processing", updatedAt: "2026-12-16T10:00:00.000Z")
        let recent = try takeout(status: "completed", updatedAt: "2026-12-17T10:30:00.000Z")
        let old = try takeout(status: "failed", updatedAt: "2026-12-17T09:59:00.000Z")
        #expect(takeoutImportToShow([running, old], now: now) == running)
        #expect(takeoutImportToShow([recent], now: now) == recent)
        #expect(takeoutImportToShow([old, running], now: now) == nil)
        #expect(takeoutImportToShow([], now: now) == nil)
    }

    @Test func aResumeNeedsTheSameImportAccountAndFile() throws {
        let item = try takeout(status: "receiving", received: 40)
        let record = TakeoutResumeRecord(importId: "imp-1", name: "export_123.zip", size: 100, bookmark: Data(), accountKey: "a")
        #expect(record.resumes(item, accountKey: "a"))
        #expect(!record.resumes(item, accountKey: "b"))
        var other = record
        other.size = 99
        #expect(!other.resumes(item, accountKey: "a"))
        #expect(!record.resumes(try takeout(status: "scanning", received: 100), accountKey: "a"))
        #expect(takeoutFileMatches(try #require(item.archive), name: "export_123.zip", size: 100))
        #expect(!takeoutFileMatches(try #require(item.archive), name: "export_124.zip", size: 100))
    }

    @Test func speedAveragesTheRecentWindow() {
        var meter = TakeoutSpeedometer(window: 10)
        meter.record(bytes: 0, at: 0)
        #expect(meter.bytesPerSecond == nil)
        meter.record(bytes: 2_000_000, at: 1)
        meter.record(bytes: 4_000_000, at: 2)
        #expect(meter.bytesPerSecond == 2_000_000)
        #expect(meter.secondsLeft(remaining: 10_000_000) == 5)
        // A stall slows the average: it spans the window back to the last sample before it.
        meter.record(bytes: 5_000_000, at: 21)
        #expect(meter.bytesPerSecond == 1_000_000.0 / 19)
        // Samples older than that fall out.
        meter.record(bytes: 15_000_000, at: 31)
        meter.record(bytes: 16_000_000, at: 32)
        #expect(meter.bytesPerSecond == 11_000_000.0 / 11)
        meter.reset()
        #expect(meter.secondsLeft(remaining: 1) == nil)
    }

    @Test func sizesAndSpeedsRead() {
        let locale = Locale(identifier: "en_US")
        #expect(formatTakeoutBytes(54_200_000, locale: locale) == "54 MB")
        #expect(formatTakeoutBytes(1_250_000_000, locale: locale) == "1.25 GB")
        #expect(formatTakeoutBytes(12_340_000_000, locale: locale) == "12.3 GB")
        #expect(formatTakeoutSpeed(17_000_000, locale: locale) == "17 MB/s")
        #expect(formatTakeoutSpeed(2_400_000, locale: locale) == "2.4 MB/s")
        #expect(formatTakeoutSpeed(nil, locale: locale) == "—")
    }
}

/// Plays the server's side of a chunked upload: stores chunks sent at the right offset, answers a resend with the
/// current state and a gap with 409, and fails the requests [failing] picks.
private final class TakeoutServer: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var received: Int64 = 0
    private var stored = Data()
    private var log: [String] = []
    let size: Int64
    let chunkSize: Int64
    var failing: @Sendable (_ method: String, _ offset: Int64?, _ attempt: Int) -> Error? = { _, _, _ in nil }

    init(size: Int64, chunkSize: Int64, received: Int64 = 0) {
        self.size = size
        self.chunkSize = chunkSize
        self.received = received
    }

    var requests: [String] { lock.withLock { log } }
    var data: Data { lock.withLock { stored } }

    func setReceived(_ value: Int64) { lock.withLock { received = value } }

    private func state() -> String {
        takeoutJSON(status: received >= size ? "scanning" : "receiving", received: received, size: size, chunkSize: chunkSize)
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let method = request.httpMethod ?? "GET"
        let offset = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
            .queryItems?.first { $0.name == "offset" }?.value.flatMap { Int64($0) }
        let (status, body): (Int, String) = try lock.withLock {
            log.append("\(method) \(request.url!.path)\(offset.map { "?\($0)" } ?? "")")
            let attempt = log.count
            if let error = failing(method, offset, attempt) { throw error }
            guard method == "PUT", let offset else { return (200, state()) }
            if offset < received { return (200, state()) }
            if offset > received { return (409, #"{"message":"Expected offset \#(received)"}"#) }
            let chunk = request.httpBody ?? Data()
            stored.append(chunk)
            received += Int64(chunk.count)
            return (200, state())
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        return (Data(body.utf8), response)
    }
}

private final class EventLog: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [TakeoutUploadEvent] = []
    func add(_ event: TakeoutUploadEvent) { lock.withLock { items.append(event) } }
    var events: [TakeoutUploadEvent] { lock.withLock { items } }
}

struct TakeoutUploaderTests {
    private let file = Data((0 ..< 100).map { UInt8($0) })

    private func uploader(
        _ server: TakeoutServer,
        source: TakeoutSource = .strava,
        sleeps: EventLog? = nil
    ) throws -> TakeoutUploader {
        let api = try KondisAPI(root: "https://kondis.example", accessToken: "tok", transport: server)
        return TakeoutUploader(source: source, api: { api }, sleep: { seconds in sleeps?.add(.retrying(delay: seconds, reason: "")) })
    }

    private func read(_ file: Data) -> @Sendable (Range<Int64>) throws -> Data {
        { range in file.subdata(in: Int(range.lowerBound) ..< Int(range.upperBound)) }
    }

    @Test func sendsTheFileInOrderedChunks() async throws {
        let server = TakeoutServer(size: 100, chunkSize: 40)
        let events = EventLog()
        let done = try await uploader(server).upload(try takeout(status: "receiving"), read: read(file)) { events.add($0) }
        #expect(done.status == .scanning)
        #expect(server.data == file)
        #expect(server.requests == [
            "PUT /api/v1/upload/strava/imports/imp-1/archive?0",
            "PUT /api/v1/upload/strava/imports/imp-1/archive?40",
            "PUT /api/v1/upload/strava/imports/imp-1/archive?80",
        ])
        let updates = events.events.compactMap { event -> Int64? in
            if case let .updated(item) = event { return item.archive?.received }
            return nil
        }
        #expect(updates == [40, 80, 100])
    }

    @Test func aKondisTakeoutGoesToItsOwnImports() async throws {
        let server = TakeoutServer(size: 100, chunkSize: 40)
        // The device thinks 40 bytes arrived; the server has none, so it asks the Kondis import where it stands.
        let start = try takeout(status: "receiving", received: 40)
        let done = try await uploader(server, source: .kondis).upload(start, read: read(file)) { _ in }
        #expect(done.archive?.received == 100)
        #expect(server.data == file)
        #expect(server.requests == [
            "PUT /api/v1/upload/kondis/imports/imp-1/archive?40",
            "GET /api/v1/upload/kondis/imports/imp-1",
            "PUT /api/v1/upload/kondis/imports/imp-1/archive?0",
            "PUT /api/v1/upload/kondis/imports/imp-1/archive?40",
            "PUT /api/v1/upload/kondis/imports/imp-1/archive?80",
        ])
    }

    @Test func aResendContinuesWhereTheServerIs() async throws {
        let server = TakeoutServer(size: 100, chunkSize: 40)
        server.setReceived(80)
        // The device thinks only 40 bytes arrived; the server has 80 (a lost answer) and stores nothing twice.
        let resumed = try await uploader(server).upload(try takeout(status: "receiving", received: 40), read: read(file)) { _ in }
        #expect(resumed.archive?.received == 100)
        #expect(server.requests.first == "PUT /api/v1/upload/strava/imports/imp-1/archive?40")
        #expect(server.requests.last == "PUT /api/v1/upload/strava/imports/imp-1/archive?80")
        #expect(server.data == file.subdata(in: 80 ..< 100))
    }

    @Test func aGapIsAConflict() async throws {
        let server = TakeoutServer(size: 100, chunkSize: 40)
        let done = try await uploader(server).upload(try takeout(status: "receiving", received: 40), read: read(file)) { _ in }
        #expect(done.archive?.received == 100)
        #expect(server.requests.prefix(2) == [
            "PUT /api/v1/upload/strava/imports/imp-1/archive?40",
            "GET /api/v1/upload/strava/imports/imp-1",
        ])
        #expect(server.data == file)
    }

    @Test func networkErrorsRetryWithBackoffThenAskTheServer() async throws {
        let server = TakeoutServer(size: 100, chunkSize: 40)
        server.failing = { method, offset, attempt in
            method == "PUT" && offset == 40 && attempt <= 5 ? URLError(.networkConnectionLost) : nil
        }
        let sleeps = EventLog()
        let events = EventLog()
        let done = try await uploader(server, sleeps: sleeps)
            .upload(try takeout(status: "receiving"), read: read(file)) { events.add($0) }
        #expect(done.archive?.received == 100)
        #expect(server.data == file)
        #expect(sleeps.events == [1, 2, 4].map { TakeoutUploadEvent.retrying(delay: $0, reason: "") })
        #expect(events.events.contains { if case .retrying = $0 { true } else { false } })
        // After three failures in a row the server is asked where the archive stands.
        #expect(server.requests.contains("GET /api/v1/upload/strava/imports/imp-1"))
    }

    @Test func aFirewallPageIsRetriedThenReportedWithItsRayID() async throws {
        let page = Data("<!DOCTYPE html><title>Attention Required! | Cloudflare</title>".utf8)
        let blocked = HTTPError(status: 403, body: page, headers: ["CF-RAY": "8f1e2d3c4b5a6978-ARN"])
        let passing = TakeoutServer(size: 100, chunkSize: 40)
        passing.failing = { method, offset, attempt in method == "PUT" && offset == 40 && attempt <= 3 ? blocked : nil }
        let done = try await uploader(passing).upload(try takeout(status: "receiving"), read: read(file)) { _ in }
        #expect(done.archive?.received == 100)

        let stuck = TakeoutServer(size: 100, chunkSize: 40)
        stuck.failing = { method, offset, _ in method == "PUT" && offset == 40 ? blocked : nil }
        await #expect(throws: TakeoutFirewallBlock(ray: "8f1e2d3c4b5a6978-ARN")) {
            _ = try await uploader(stuck).upload(try takeout(status: "receiving"), read: read(file)) { _ in }
        }
        // The server's own 403 is a refusal, not a firewall.
        #expect(takeoutFirewallBlock(HTTPError(status: 403, body: Data(#"{"message":"Forbidden"}"#.utf8))) == nil)
    }

    @Test func refusalsStopTheUpload() async {
        let server = TakeoutServer(size: 100, chunkSize: 40)
        server.failing = { _, _, _ in HTTPError(status: 404) }
        await #expect(throws: HTTPError.self) {
            _ = try await uploader(server).upload(try takeout(status: "receiving"), read: read(file)) { _ in }
        }
        #expect(server.requests.count == 1)
    }

    @Test func anImportThatStoppedReceivingEndsTheUpload() async throws {
        let server = TakeoutServer(size: 100, chunkSize: 40)
        let cancelled = try takeout(status: "cancelled", received: 40)
        let result = try await uploader(server).upload(cancelled, read: read(file)) { _ in }
        #expect(result.status == .cancelled)
        #expect(server.requests.isEmpty)
    }

    @Test func chunksAreSentRaw() async throws {
        let transport = FakeTransport()
        transport.body = Data(takeoutJSON(status: "receiving", received: 40).utf8)
        let api = try KondisAPI(root: "https://kondis.example", accessToken: "tok", transport: transport)
        _ = try await api.uploadTakeoutChunk(.strava, id: "imp 1", offset: 0, data: Data([1, 2, 3]))
        let request = try #require(transport.requests.first)
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.absoluteString == "https://kondis.example/api/v1/upload/strava/imports/imp%201/archive?offset=0")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/octet-stream")
        #expect(request.value(forHTTPHeaderField: "X-Kondis-Authorization") == "Bearer tok")
        #expect(request.httpBody == Data([1, 2, 3]))
    }

    @Test func createSendsNameAndSize() async throws {
        let transport = FakeTransport()
        transport.status = 201
        transport.body = Data(takeoutJSON(status: "receiving").utf8)
        let api = try KondisAPI(root: "https://kondis.example", transport: transport)
        let created = try await api.createTakeoutImport(.strava, name: "export_123.zip", size: 100)
        #expect(created.archive?.chunkSize == 40)
        let request = try #require(transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/api/v1/upload/strava/imports")
        #expect(String(decoding: request.httpBody ?? Data(), as: UTF8.self) == #"{"name":"export_123.zip","size":100}"#)
    }

    @Test func eachSourceHasItsOwnImports() async throws {
        let transport = FakeTransport()
        transport.body = Data(takeoutJSON(status: "receiving").utf8)
        let api = try KondisAPI(root: "https://kondis.example", transport: transport)
        _ = try await api.createTakeoutImport(.kondis, name: "kondis-takeout-1.zip", size: 100)
        _ = try await api.takeoutImport(.kondis, id: "imp-1")
        _ = try await api.uploadTakeoutChunk(.kondis, id: "imp-1", offset: 0, data: Data([1]))
        try await api.cancelTakeoutImport(.kondis, id: "imp-1")
        transport.body = Data(#"{"imports":[]}"#.utf8)
        _ = try await api.takeoutImports(.kondis)
        _ = try await api.takeoutImports(.strava)
        #expect(transport.requests.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" } == [
            "POST /api/v1/upload/kondis/imports",
            "GET /api/v1/upload/kondis/imports/imp-1",
            "PUT /api/v1/upload/kondis/imports/imp-1/archive",
            "POST /api/v1/upload/kondis/imports/imp-1/cancel",
            "GET /api/v1/upload/kondis/imports",
            "GET /api/v1/upload/strava/imports",
        ])
        #expect(TakeoutSource.kondis.serverPath == "/api/v1/upload/kondis/imports")
        #expect(TakeoutSource.strava.serverPath == "/api/v1/upload/strava/imports")
    }
}

struct TakeoutFileReaderTests {
    @Test func readsExactlyTheRangeAsked() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("takeout-\(UUID().uuidString).zip")
        try Data((0 ..< 100).map { UInt8($0) }).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let reader = try TakeoutFileReader(url: url)
        #expect(reader.size == 100)
        #expect(try reader.read(40 ..< 80) == Data((40 ..< 80).map { UInt8($0) }))
        #expect(try reader.read(80 ..< 100).count == 20)
        #expect(throws: KondisError.self) { try reader.read(90 ..< 110) }
    }
}
