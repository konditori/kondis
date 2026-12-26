import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// Formatted once here: on Linux, the first use of the shared date formatter must not come from several tests at once.
private let startedAt: Date = {
    let date = Date(timeIntervalSince1970: 1_786_600_800)
    _ = KondisDate.string(from: date)
    return date
}()

/// Keeps live activities the way the server does: a sequence number it already has is ignored.
private final class LiveServer: HTTPTransport, @unchecked Sendable {
    enum Trouble {
        /// Requests never arrive.
        case offline
        /// Requests arrive, but their answers get lost.
        case losesAnswers
    }

    private let lock = NSLock()
    private var log: [String] = []
    private var sessionIds: [String] = []
    private var stored: [[Int: String]] = []
    private var statuses: [String] = []
    private var trouble: Trouble?
    private var held = false

    var requests: [String] { lock.withLock { log } }
    /// The client session of each live activity, in the order they were created: live1, live2 and so on.
    var created: [String] { lock.withLock { sessionIds } }
    var lastStatus: String? { lock.withLock { statuses.last } }

    func set(_ value: Trouble?) { lock.withLock { trouble = value } }
    /// While true, requests wait before the server handles them, until they time out.
    func hold(_ value: Bool) { lock.withLock { held = value } }
    func forgetRequests() { lock.withLock { log = [] } }

    /// The times of the points of live activity [number], in the order of their numbers; nil when a number is missing.
    func route(_ number: Int = 1) -> [String]? {
        let points = lock.withLock { stored.indices.contains(number - 1) ? stored[number - 1] : [:] }
        let times = (0 ..< points.count).compactMap { points[$0 + 1] }
        return times.count == points.count ? times : nil
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path.replacingOccurrences(of: "/api/v1/live-activities", with: "") ?? ""
        let body = request.httpBody.flatMap { try? KondisJSON.decoder().decode(JSONValue.self, from: $0) }
        lock.withLock { log.append("\(request.httpMethod ?? "GET") \(path)") }
        let deadline = ContinuousClock.now + .seconds(10)
        while lock.withLock({ held }) {
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(1))
        }
        let answer = try lock.withLock {
            if trouble == .offline { throw URLError(.notConnectedToInternet) }
            let answer = try handle(request.httpMethod, path, body)
            if trouble == .losesAnswers { throw URLError(.networkConnectionLost) }
            return answer
        }
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)
        else { throw URLError(.badURL) }
        return (Data(answer.utf8), response)
    }

    private func handle(_ method: String?, _ path: String, _ body: JSONValue?) throws -> String {
        if path.isEmpty {
            guard case let .string(sessionId)? = body?["clientSessionId"] else { throw URLError(.cannotParseResponse) }
            if !sessionIds.contains(sessionId) {
                sessionIds.append(sessionId)
                stored.append([:])
            }
            return answer(sessionIds.firstIndex(of: sessionId) ?? 0)
        }
        let index = path.split(separator: "/").first.flatMap { Int($0.dropFirst("live".count)) }.map { $0 - 1 } ?? 0
        if path.hasSuffix("/share") { return #"{"token":"abc"}"# }
        if method == "PATCH", case let .string(status)? = body?["status"] { statuses.append(status) }
        if case let .array(points)? = body?["points"] {
            guard (1 ... 100).contains(points.count) else { throw URLError(.badServerResponse) }
            for point in points {
                guard case let .number(sequence)? = point["sequence"], case let .string(time)? = point["recordedAt"]
                else { throw URLError(.cannotParseResponse) }
                if stored[index][Int(sequence)] == nil { stored[index][Int(sequence)] = time }
            }
        }
        return answer(index)
    }

    private func answer(_ index: Int) -> String {
        #"{"id":"live\#(index + 1)","lastSequence":\#(stored[index].keys.max() ?? 0)}"#
    }
}

private final class ManualClock: @unchecked Sendable {
    private let lock = NSLock()
    private var instant = ContinuousClock.now
    var now: ContinuousClock.Instant { lock.withLock { instant } }
    func advance(_ duration: Duration) { lock.withLock { instant += duration } }
}

/// A recording of [points] fixes, one a second.
private func recording(_ points: Int) -> RecordingState {
    RecordingState(
        mode: .recording,
        startedAt: startedAt,
        elapsedSeconds: Int64(points),
        points: (0 ..< points).map { index in
            TrackPoint(
                latitude: 57.7,
                longitude: 11.9,
                recordedAt: startedAt.addingTimeInterval(Double(index)),
                accuracyMeters: 3
            )
        }
    )
}

private func times(_ points: Int) -> [String] {
    recording(points).points.map { KondisDate.string(from: $0.recordedAt) }
}

private func eventually(_ condition: () async -> Bool) async throws {
    for _ in 0 ..< 10000 {
        if await condition() { return }
        try await Task.sleep(for: .milliseconds(1))
    }
    Issue.record("Waited too long")
}

@Suite(.timeLimit(.minutes(1)))
struct LiveTrackerTests {
    private let server = LiveServer()
    private let clock = ManualClock()
    private let live: LiveTracker

    init() {
        _ = startedAt
        live = LiveTracker(
            api: { [server] in try KondisAPI(root: "https://kondis.example", accessToken: "t", transport: server) },
            now: { [clock] in clock.now }
        )
    }

    @Test func sendsAllPointsItIsBehindWithEachOnce() async throws {
        try await live.start(sport: "run", startedAt: startedAt)
        try await live.sync(recording(250))
        try await live.sync(recording(260))

        #expect(server.route() == times(260))
        #expect(server.requests == ["POST "] + Array(repeating: "POST /live1/points", count: 4))
    }

    @Test func isDueEveryTenSecondsAndOnlyWithSomethingToSend() async throws {
        #expect(await !live.syncDue(recording(5)))
        try await live.start(sport: "run", startedAt: startedAt)
        clock.advance(.milliseconds(9999))
        #expect(await !live.syncDue(recording(5)))
        clock.advance(.milliseconds(1))
        #expect(await !live.syncDue(recording(0)))
        #expect(await live.syncDue(recording(5)))
        try await live.sync(recording(5))
        clock.advance(.seconds(10))
        #expect(await !live.syncDue(recording(5)))
        #expect(await live.syncDue(recording(6)))
    }

    @Test func waitsLongerWhileTheServerCannotBeReachedAndCreatesOneLiveActivity() async throws {
        // Every create reaches the server, which the phone never hears.
        server.set(.losesAnswers)
        await #expect(throws: (any Error).self) { try await live.start(sport: "run", startedAt: startedAt) }
        var waits: [Int] = []
        for _ in 0 ..< 5 {
            var seconds = 0
            while await !live.syncDue(recording(1)), seconds < 100 {
                clock.advance(.seconds(1))
                seconds += 1
            }
            waits.append(seconds)
            await #expect(throws: (any Error).self) { try await live.sync(recording(1)) }
        }
        #expect(waits == [10, 20, 40, 60, 60])

        server.set(nil)
        clock.advance(.seconds(60))
        try await live.sync(recording(1))
        clock.advance(.seconds(10))
        #expect(await live.syncDue(recording(2)))
        #expect(server.requests.filter { $0 == "POST " }.count == 7)
        #expect(server.created.count == 1)
        #expect(server.route() == times(1))
    }

    @Test func aSyncDuringAnotherDoesNothingAndAStateChangeWaitsForIt() async throws {
        try await live.start(sport: "run", startedAt: startedAt)
        server.forgetRequests()
        server.hold(true)
        let first = Task { [live] in try await live.sync(recording(3)) }
        try await eventually { server.requests.count == 1 }
        clock.advance(.seconds(60))
        #expect(await !live.syncDue(recording(4)))
        try await live.sync(recording(4))
        #expect(await live.waiters.isEmpty)
        let pause = Task { [live] in try await live.updateState("paused", recording(4)) }
        try await eventually { await live.waiters.count == 1 }
        #expect(server.requests == ["POST /live1/points"])
        server.hold(false)
        try await first.value
        try await pause.value

        #expect(server.route() == times(4))
        #expect(server.requests == ["POST /live1/points", "POST /live1/points", "PATCH /live1"])
        #expect(server.lastStatus == "paused")
    }

    @Test func aRecordingThatWasNeverCreatedIsNotCreatedAfterItIsDiscarded() async throws {
        server.set(.offline)
        await #expect(throws: (any Error).self) { try await live.start(sport: "run", startedAt: startedAt) }
        server.set(nil)
        try await live.discard()
        clock.advance(.seconds(60))

        #expect(await !live.syncDue(recording(1)))
        try await live.sync(recording(1))
        #expect(server.requests == ["POST "])
    }

    @Test func aNewRecordingDoesNotGoToTheLiveActivityOfTheLastOne() async throws {
        try await live.start(sport: "run", startedAt: startedAt)
        try await live.sync(recording(150))
        server.set(.offline)
        await #expect(throws: (any Error).self) {
            try await live.start(sport: "ride", startedAt: startedAt.addingTimeInterval(200))
        }
        #expect(await live.liveActivityId == nil)
        server.set(nil)
        try await live.sync(recording(5))

        #expect(await live.liveActivityId == "live2")
        #expect(server.route(1) == times(150))
        #expect(server.route(2) == times(5))
    }

    @Test func goesOnWithTheRightNumbersAfterAFailureHalfway() async throws {
        try await live.start(sport: "run", startedAt: startedAt)
        try await live.sync(recording(30))
        // The batch is stored, but the phone does not hear so and sends the same numbers again.
        server.set(.losesAnswers)
        await #expect(throws: (any Error).self) { try await live.sync(recording(250)) }
        #expect(server.route() == times(130))
        server.set(.offline)
        await #expect(throws: (any Error).self) { try await live.sync(recording(300)) }
        server.set(nil)
        try await live.sync(recording(420))

        #expect(server.route() == times(420))
    }

    @Test func endingSendsAllThatIsMissingFirst() async throws {
        try await live.start(sport: "run", startedAt: startedAt)
        server.set(.offline)
        await #expect(throws: (any Error).self) { try await live.sync(recording(340)) }
        server.set(nil)
        try await live.updateState("ended", recording(350))

        #expect(server.route() == times(350))
        #expect(server.requests.suffix(5) == Array(repeating: "POST /live1/points", count: 4) + ["PATCH /live1"])
        #expect(server.lastStatus == "ended")
    }

    /// Without the missing points the server must not hear that the recording has ended.
    @Test func endingOfflineLeavesTheLiveActivityAsItWasAndTheNextRecordingAlone() async throws {
        try await live.start(sport: "run", startedAt: startedAt)
        try await live.sync(recording(120))
        server.set(.offline)
        await #expect(throws: (any Error).self) { try await live.updateState("ended", recording(300)) }
        #expect(server.lastStatus == nil)
        server.set(nil)
        try await live.start(sport: "run", startedAt: startedAt.addingTimeInterval(400))
        try await live.sync(recording(7))

        #expect(server.route(1) == times(120))
        #expect(server.route(2) == times(7))
    }

    /// The tracker only lives as long as the app.
    @Test func aRecordingRestoredAfterTheAppWasKilledGoesOnInItsLiveActivity() async throws {
        let store = RecordingMemoryPersistence()
        let machine = RecordingMachine(store: store)
        machine.start()
        let sessionId = try #require(machine.state.liveSessionId)
        try await live.start(sport: "run", startedAt: startedAt, sessionId: sessionId)
        try await live.sync(recording(120))

        // The last checkpoint was a few seconds older than what followers had seen, and at first there is no network.
        let restored = try #require(RecordingMachine(store: store).state.liveSessionId)
        let relaunched = LiveTracker(
            api: { [server] in try KondisAPI(root: "https://kondis.example", accessToken: "t", transport: server) },
            now: { [clock] in clock.now }
        )
        server.set(.offline)
        await #expect(throws: (any Error).self) {
            try await relaunched.start(sport: "run", startedAt: startedAt, sessionId: restored)
        }
        server.set(nil)
        clock.advance(.seconds(10))
        #expect(await relaunched.syncDue(recording(115)))
        try await relaunched.sync(recording(115))
        clock.advance(.seconds(10))
        #expect(await !relaunched.syncDue(recording(115)))
        try await relaunched.sync(recording(130))
        try await relaunched.updateState("ended", recording(135))

        #expect(server.created == [sessionId])
        #expect(server.route() == times(135))
        #expect(server.lastStatus == "ended")
        #expect(try await relaunched.shareURL() != nil)
    }

    /// A recording from an app version that did not keep the live activity's name is not followed any further.
    @Test func sendsNothingBeforeARecordingIsStarted() async throws {
        #expect(await !live.syncDue(recording(300)))
        try await live.sync(recording(300))
        try await live.updateState("ended", recording(300))

        #expect(server.requests.isEmpty)
    }

    @Test func aDiscardGoesBeforeTheRestOfALongSync() async throws {
        try await live.start(sport: "run", startedAt: startedAt)
        server.forgetRequests()
        server.hold(true)
        let sync = Task { [live] in try await live.sync(recording(1000)) }
        try await eventually { server.requests.count == 1 }
        let discard = Task { [live] in try await live.discard() }
        try await eventually { await live.waiters.count == 1 }
        server.hold(false)
        try await sync.value
        try await discard.value

        #expect(server.requests == ["POST /live1/points", "DELETE /live1"])
        clock.advance(.seconds(60))
        #expect(await !live.syncDue(recording(1000)))
    }

    @Test func aShareDuringALongSyncDelaysTheRestToTheNextOne() async throws {
        try await live.start(sport: "run", startedAt: startedAt)
        server.hold(true)
        let sync = Task { [live] in try await live.sync(recording(500)) }
        try await eventually { server.requests.count == 2 }
        let share = Task { [live] in try await live.shareURL() }
        try await eventually { await live.waiters.count == 1 }
        server.hold(false)
        try await sync.value

        #expect(try await share.value?.absoluteString == "https://kondis.example/live/abc")
        #expect(server.route() == times(100))
        clock.advance(.seconds(10))
        #expect(await live.syncDue(recording(510)))
        try await live.sync(recording(510))
        #expect(server.route() == times(510))
    }
}
