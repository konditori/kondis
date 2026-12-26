import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// Answers each request with what [respond] returns for its method and API path, and remembers the requests.
final class RecordingScriptedTransport: HTTPTransport, @unchecked Sendable {
    struct Sent {
        var method: String
        var path: String
        var query: String?
        var body: JSONValue?
    }

    private let lock = NSLock()
    private var sent: [Sent] = []
    private let respond: @Sendable (_ method: String, _ path: String, _ query: String?) -> (Int, String)

    convenience init(respond: @escaping @Sendable (_ method: String, _ path: String) -> (Int, String)) {
        self.init(respondToQuery: { method, path, _ in respond(method, path) })
    }

    init(respondToQuery respond: @escaping @Sendable (_ method: String, _ path: String, _ query: String?) -> (Int, String)) {
        self.respond = respond
    }

    var requests: [Sent] { lock.withLock { sent } }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let method = request.httpMethod ?? "GET"
        let path = request.url?.path.replacingOccurrences(of: "/api/v1/", with: "") ?? ""
        let body = request.httpBody.flatMap { try? KondisJSON.decoder().decode(JSONValue.self, from: $0) }
        lock.withLock { sent.append(Sent(method: method, path: path, query: request.url?.query, body: body)) }
        let (status, text) = respond(method, path, request.url?.query)
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)
        else { throw URLError(.badURL) }
        return (Data(text.utf8), response)
    }
}

private func point(_ index: Int) -> TrackPoint {
    TrackPoint(
        latitude: 57.7 + Double(index) * 0.0001,
        longitude: 11.9,
        recordedAt: Date(timeIntervalSince1970: 1_786_600_800 + Double(index)),
        accuracyMeters: 3
    )
}

struct RecordingLiveTrackerTests {
    private func tracker(_ transport: RecordingScriptedTransport) -> LiveTracker {
        LiveTracker(api: { try KondisAPI(root: "https://kondis.example", accessToken: "t", transport: transport) })
    }

    @Test func sendsPointsInNumberedBatches() async throws {
        let transport = RecordingScriptedTransport { _, _ in (200, #"{"id":"live1","lastSequence":0}"#) }
        let live = tracker(transport)
        let startedAt = Date(timeIntervalSince1970: 1_786_600_800)
        try await live.start(sport: "run", startedAt: startedAt)
        let recording = RecordingState(
            mode: .recording,
            startedAt: startedAt,
            elapsedSeconds: 170,
            distanceMeters: 500,
            points: (0 ..< 170).map(point)
        )

        try await live.sync(recording)
        try await live.sync(recording)

        let requests = transport.requests
        #expect(requests.map(\.path) == ["live-activities", "live-activities/live1/points", "live-activities/live1/points"])
        #expect(requests[0].body?["sport"] == "run")
        #expect(requests[0].body?["startedAt"] == "2026-08-13T06:00:00.000Z")
        let first = requests[1].body?["points"]
        let second = requests[2].body?["points"]
        guard case let .array(firstPoints) = first, case let .array(secondPoints) = second else {
            Issue.record("No points sent")
            return
        }
        #expect(firstPoints.count == 100)
        #expect(firstPoints.first?["sequence"] == 1)
        #expect(secondPoints.count == 70)
        #expect(secondPoints.first?["sequence"] == 101)
        #expect(secondPoints.last?["sequence"] == 170)
        #expect(requests[2].body?["elapsedSeconds"] == 170)
    }

    @Test func createsTheLiveActivityLaterWhenTheStartFailed() async throws {
        let failing = LockedFlag(true)
        let transport = RecordingScriptedTransport { _, path in
            if path == "live-activities", failing.value { return (503, "{}") }
            return (200, #"{"id":"live1","lastSequence":2}"#)
        }
        let live = tracker(transport)
        await #expect(throws: HTTPError.self) {
            try await live.start(sport: "walk", startedAt: Date())
        }
        failing.value = false
        try await live.sync(RecordingState(mode: .recording, points: (0 ..< 5).map(point)))

        let requests = transport.requests
        #expect(requests.map(\.path) == ["live-activities", "live-activities", "live-activities/live1/points"])
        // The retried create keeps the session id, so the server can match it to one it already made.
        #expect(requests[0].body?["clientSessionId"] == requests[1].body?["clientSessionId"])
        // The server already had two points; only the rest go.
        guard case let .array(points) = requests[2].body?["points"] else {
            Issue.record("No points sent")
            return
        }
        #expect(points.first?["sequence"] == 3)
        #expect(points.count == 3)
    }

    @Test func stateUpdatesShareAndDiscard() async throws {
        let transport = RecordingScriptedTransport { _, path in
            if path.hasSuffix("/share") { return (200, #"{"token":"abc"}"#) }
            return (200, #"{"id":"live1","lastSequence":0}"#)
        }
        let live = tracker(transport)
        #expect(try await live.shareURL() == nil)
        try await live.start(sport: "run", startedAt: Date())
        try await live.updateState("paused", RecordingState(mode: .paused, elapsedSeconds: 9, distanceMeters: 20))
        let url = try await live.shareURL()
        try await live.discard()
        try await live.sync(RecordingState(mode: .recording, points: [point(0)]))

        #expect(url?.absoluteString == "https://kondis.example/live/abc")
        let requests = transport.requests
        #expect(requests.map { "\($0.method) \($0.path)" } == [
            "POST live-activities",
            "PATCH live-activities/live1",
            "POST live-activities/live1/share",
            "DELETE live-activities/live1",
        ])
        #expect(requests[1].body?["status"] == "paused")
        #expect(requests[1].body?["distanceMeters"] == 20)
    }
}

final class LockedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Bool
    init(_ value: Bool) { stored = value }
    var value: Bool {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
}

struct RecordingUploadQueueTests {
    private let startedAt = "2026-08-13T06:00:00.000Z"

    private func makeQueue() -> (RecordingUploadQueue, URL) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let queue = RecordingUploadQueue(
            directory: root.appendingPathComponent("recordings"),
            store: JSONFileStore(url: root.appendingPathComponent("queue.json")),
            matchAttempts: 2,
            matchDelay: .zero
        )
        return (queue, root)
    }

    private func enqueueRecording(_ queue: RecordingUploadQueue, title: String = "Morning Run") async throws -> QueuedRecording {
        let fileName = queue.fileName(startedAt: Date(timeIntervalSince1970: 1_786_600_800))
        let recording = RecordingState(startedAt: Date(timeIntervalSince1970: 1_786_600_800), points: [point(0)])
        try GpxWriter.write(to: queue.fileURL(fileName), recording: recording, sport: "run", title: title)
        let queued = QueuedRecording(
            accountKey: "https://k.example|u1",
            gpxFileName: fileName,
            title: title,
            sport: "run",
            startedAt: startedAt
        )
        try await queue.enqueue(queued)
        return queued
    }

    private func api(_ transport: RecordingScriptedTransport) -> KondisAPIProvider {
        { try KondisAPI(root: "https://k.example", accessToken: "t", transport: transport) }
    }

    @Test func uploadsFindsNamesAndForgetsTheRecording() async throws {
        let (queue, root) = makeQueue()
        defer { try? FileManager.default.removeItem(at: root) }
        let queued = try await enqueueRecording(queue)
        #expect(queued.localActivityId.hasPrefix("local-"))
        let transport = RecordingScriptedTransport { method, path in
            switch (method, path) {
            case ("POST", "upload/activity"): return (202, #"{"byteSize":10,"queued":true}"#)
            case ("GET", "activities"):
                return (200, """
                {"activities":[
                  {"id":"far","sport":"run","startedAt":"2026-08-13T05:00:00.000Z"},
                  {"id":"other-title","sport":"run","name":"Commute","startedAt":"2026-08-13T06:00:01.000Z"},
                  {"id":"a1","sport":"run","startedAt":"2026-08-13T06:00:03.000Z"}
                ],"total":3}
                """)
            case ("PUT", "activities/a1"): return (200, #"{"id":"a1","sport":"run","startedAt":"x"}"#)
            default: return (404, "{}")
            }
        }

        let remaining = await queue.sync(accountKey: queued.accountKey, api: api(transport))

        #expect(!remaining)
        #expect(await queue.uploadedActivityId(localActivityId: queued.localActivityId) == "a1")
        #expect(await queue.queued(accountKey: queued.accountKey).isEmpty)
        #expect(!FileManager.default.fileExists(atPath: queue.fileURL(queued.gpxFileName).path))
        let requests = transport.requests
        #expect(requests.map(\.path) == ["upload/activity", "activities", "activities/a1"])
        #expect(requests[2].body?["name"] == "Morning Run")
    }

    @Test func aFailedUploadStaysQueued() async throws {
        let (queue, root) = makeQueue()
        defer { try? FileManager.default.removeItem(at: root) }
        let queued = try await enqueueRecording(queue)
        let transport = RecordingScriptedTransport { _, _ in (503, "{}") }

        let remaining = await queue.sync(accountKey: queued.accountKey, api: api(transport))

        #expect(remaining)
        let waiting = await queue.queued(accountKey: queued.accountKey)
        #expect(waiting.map(\.localActivityId) == [queued.localActivityId])
        #expect(waiting.first?.uploadStarted == false)
        #expect(FileManager.default.fileExists(atPath: queue.fileURL(queued.gpxFileName).path))
        // Another account never sends it.
        #expect(await !queue.sync(accountKey: "https://k.example|u2", api: api(transport)))
    }

    @Test func anUploadedFileIsNotSentAgainWhileItsActivityIsFound() async throws {
        let (queue, root) = makeQueue()
        defer { try? FileManager.default.removeItem(at: root) }
        let queued = try await enqueueRecording(queue, title: "")
        let parsed = LockedFlag(false)
        let transport = RecordingScriptedTransport { method, path in
            switch (method, path) {
            case ("POST", "upload/activity"): return (202, #"{"byteSize":10,"queued":true}"#)
            case ("GET", "activities"):
                return parsed.value
                    ? (200, #"{"activities":[{"id":"a2","sport":"run","startedAt":"2026-08-13T06:00:00.000Z"}],"total":1}"#)
                    : (200, #"{"activities":[],"total":0}"#)
            default: return (404, "{}")
            }
        }

        #expect(await queue.sync(accountKey: queued.accountKey, api: api(transport)))
        #expect(await queue.queued(accountKey: queued.accountKey).first?.waitingForServer == true)
        parsed.value = true
        #expect(await !queue.sync(accountKey: queued.accountKey, api: api(transport)))

        let paths = transport.requests.map(\.path)
        #expect(paths.filter { $0 == "upload/activity" }.count == 1)
        // An empty title leaves the server's name alone.
        #expect(!paths.contains("activities/a2"))
        #expect(await queue.uploadedActivityId(localActivityId: queued.localActivityId) == "a2")
    }

    @Test func onlyARecordingTheServerLacksIsUnsent() async throws {
        let (queue, root) = makeQueue()
        defer { try? FileManager.default.removeItem(at: root) }
        #expect(await !queue.hasUnsent(accountKey: "https://k.example|u1"))
        let queued = try await enqueueRecording(queue)
        #expect(await queue.hasUnsent(accountKey: queued.accountKey))
        #expect(await !queue.hasUnsent(accountKey: "https://k.example|u2"))

        let reachable = LockedFlag(false)
        let transport = RecordingScriptedTransport { method, _ in
            guard reachable.value else { return (503, "{}") }
            return method == "POST" ? (202, #"{"byteSize":10,"queued":true}"#) : (200, #"{"activities":[],"total":0}"#)
        }
        #expect(await queue.sync(accountKey: queued.accountKey, api: api(transport)))
        #expect(await queue.hasUnsent(accountKey: queued.accountKey))

        // The server has it, but has not made its activity yet: still queued, no longer unsent.
        reachable.value = true
        #expect(await queue.sync(accountKey: queued.accountKey, api: api(transport)))
        #expect(await !queue.queued(accountKey: queued.accountKey).isEmpty)
        #expect(await !queue.hasUnsent(accountKey: queued.accountKey))
    }

    @Test func overlappingSyncsSendARecordingOnce() async throws {
        let (queue, root) = makeQueue()
        defer { try? FileManager.default.removeItem(at: root) }
        let queued = try await enqueueRecording(queue, title: "")
        let transport = RecordingScriptedTransport { method, _ in
            method == "POST"
                ? (202, #"{"byteSize":10,"queued":true}"#)
                : (200, #"{"activities":[{"id":"a1","sport":"run","startedAt":"2026-08-13T06:00:00.000Z"}],"total":1}"#)
        }
        let provider = api(transport)

        await withTaskGroup(of: Bool.self) { group in
            for _ in 0 ..< 10 {
                group.addTask { await queue.sync(accountKey: queued.accountKey, api: provider) }
            }
        }

        #expect(transport.requests.filter { $0.path == "upload/activity" }.count == 1)
        #expect(await queue.queued(accountKey: queued.accountKey).isEmpty)
    }

    /// Syncs one recording against a server with [activities], newest first, that honours the limit; returns
    /// the limits asked for and the activity found.
    private func limits(_ activities: [(id: String, startedAt: String)]) async throws -> ([String], String?) {
        let (queue, root) = makeQueue()
        defer { try? FileManager.default.removeItem(at: root) }
        let queued = try await enqueueRecording(queue, title: "")
        let transport = RecordingScriptedTransport(respondToQuery: { method, path, query in
            guard method == "GET", path == "activities" else { return (202, #"{"byteSize":10,"queued":true}"#) }
            let limit = query.flatMap { Int($0.replacingOccurrences(of: "limit=", with: "")) } ?? 50
            let page = activities.prefix(limit).map { #"{"id":"\#($0.id)","sport":"run","startedAt":"\#($0.startedAt)"}"# }
            return (200, #"{"activities":[\#(page.joined(separator: ","))],"total":\#(activities.count)}"#)
        })
        _ = await queue.sync(accountKey: queued.accountKey, api: api(transport))
        let asked = transport.requests.filter { $0.method == "GET" }.compactMap(\.query)
        return await (asked, queue.uploadedActivityId(localActivityId: queued.localActivityId))
    }

    @Test func looksAmongAFewActivitiesUnlessTheyAreAllNewer() async throws {
        let older = (1 ... 9).map { (id: "old\($0)", startedAt: "2026-08-1\(2 - $0 / 9)T0\(9 - $0):00:00.000Z") }
        let newer = (1 ... 9).map { (id: "new\($0)", startedAt: "2026-08-14T0\(9 - $0):00:00.000Z") }
        let match = (id: "a1", startedAt: "2026-08-13T06:00:00.000Z")

        #expect(try await limits([match] + older) == (["limit=5"], "a1"))
        #expect(try await limits(Array(newer.prefix(3)) + [match] + older) == (["limit=5"], "a1"))
        // Not there yet: asks again, still for a few.
        #expect(try await limits(older) == (["limit=5", "limit=5"], nil))
        #expect(try await limits(newer + [match] + older) == (["limit=5", "limit=50"], "a1"))
        #expect(try await limits(newer + older) == (["limit=5", "limit=50", "limit=50"], nil))
        // A closer start may come after the few.
        let close = (1 ... 5).map { (id: "close\($0)", startedAt: "2026-08-13T06:00:0\(9 - $0).000Z") }
        #expect(try await limits(close + [match]) == (["limit=5", "limit=50"], "a1"))
    }

    @Test func matchPicksTheClosestStartWithTheTitleOrNoName() {
        let activities = [
            Activity(id: "late", sport: "run", startedAt: "2026-08-13T06:01:50.000Z"),
            Activity(id: "close", sport: "run", name: "Morning Run", startedAt: "2026-08-13T05:59:30.000Z"),
            Activity(id: "renamed", sport: "run", name: "Other", startedAt: "2026-08-13T06:00:00.000Z"),
            Activity(id: "too-late", sport: "run", startedAt: "2026-08-13T06:02:01.000Z"),
        ]
        #expect(RecordingUploadQueue.match(startedAt: startedAt, title: "Morning Run", in: activities) == "close")
        #expect(RecordingUploadQueue.match(startedAt: startedAt, title: "Morning Run", in: [activities[3]]) == nil)
        #expect(RecordingUploadQueue.match(startedAt: "not a date", title: "", in: activities) == nil)
    }
}
