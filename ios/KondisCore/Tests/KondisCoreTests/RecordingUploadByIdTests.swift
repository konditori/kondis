import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// Random numbers that are the same for the same seed.
private struct SeededGenerator: RandomNumberGenerator {
    var state: UInt64

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var value = state
        value = (value ^ (value >> 30)) &* 0xBF58_476D_1CE4_E5B9
        value = (value ^ (value >> 27)) &* 0x94D0_49BB_1331_11EB
        return value ^ (value >> 31)
    }
}

/// Recordings that wait to be sent, and what goes wrong while they are.
private struct UploadScenario {
    struct Recording {
        enum Before {
            case waiting
            /// Sent, but not found yet; by an older version of the app when [withId] is false.
            case sent(withId: Bool)
            /// The app was killed before it heard that the server has the file.
            case sentUnheard
        }

        var id: String
        var title = "Run"
        var startedAt = Date(timeIntervalSince1970: 1_786_600_800)
        /// How many requests after the upload the activity shows up; nil when the import fails.
        var importedAfter: Int? = 0
        /// How the server refuses the file.
        var refusal: Int?
        var before = Before.waiting
        /// The number of the request before which the server loses it, as when it goes back to a backup. One whose
        /// activity the app was told of by then stays.
        var lostBefore: Int?
    }

    enum Fault {
        /// The connection is gone before or after the server handles the request, and comes back for the next sync.
        case dropped(handled: Bool)
        /// The same, and the app is killed.
        case killed(handled: Bool)
        case status(Int)
    }

    var recordings: [Recording]
    /// By the number of the request.
    var faults: [Int: Fault] = [:]
    /// Whether the server is from before uploads had ids.
    var oldServer = false
}

extension UploadScenario {
    /// Some of the recordings start close together. Then none is told by its start, which can take one for another.
    init(seed: UInt64, closeStarts: Bool) {
        var random = SeededGenerator(state: seed)
        func chance(_ one: Int) -> Bool { Int.random(in: 0 ..< one, using: &random) == 0 }
        self.init(recordings: [], oldServer: !closeStarts && chance(5))
        var start = Date(timeIntervalSince1970: 1_786_600_800)
        for index in 0 ..< Int.random(in: 1 ... 6, using: &random) {
            start = start.addingTimeInterval(closeStarts && chance(2) ? Double(Int.random(in: 20 ... 280, using: &random)) : 7200)
            let before: Recording.Before = switch Int.random(in: 0 ..< 10, using: &random) {
            case 0: .sent(withId: closeStarts || !oldServer)
            case 1 where !closeStarts: .sent(withId: false)
            case 2: .sentUnheard
            default: .waiting
            }
            recordings.append(Recording(
                id: "r\(index)",
                title: ["", "Run", "Run", "Walk"].randomElement(using: &random) ?? "",
                startedAt: start,
                importedAfter: chance(10) ? nil : .random(in: 0 ... 12, using: &random),
                refusal: chance(12) ? 413 : nil,
                before: before
            ))
            // Without an id, nothing says that the server lost it.
            if case .sent(false) = before { continue }
            if !oldServer, recordings[index].refusal == nil,
               chance(6) { recordings[index].lostBefore = .random(in: 1 ... 30, using: &random) }
        }
        for _ in 0 ..< Int.random(in: 0 ... 5, using: &random) {
            let handled = Bool.random(using: &random)
            faults[.random(in: 1 ... 30, using: &random)] = switch Int.random(in: 0 ..< 5, using: &random) {
            case 0, 1: .dropped(handled: handled)
            case 2, 3: .killed(handled: handled)
            default: .status([429, 500, 503].randomElement(using: &random) ?? 500)
            }
        }
    }
}

/// A server that imports uploads after a while, in any order, behind a connection with the faults of a scenario. The
/// recording at an index is the upload "u" and the activity "a" with that index.
private final class UploadServer: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private let recordings: [UploadScenario.Recording]
    private let oldServer: Bool
    private var faults: [Int: UploadScenario.Fault]
    private var sent: [String] = []
    private var offline = false
    private var killedNow = false
    /// The files the server has, with the requests left until each is imported.
    private var importing: [Int: Int?] = [:]
    private var names: [Int: String?] = [:]
    private var imported: Set<Int> = []
    /// Those the server has from before they came with an id.
    private var duplicates: Set<Int> = []
    private var losses: [Int: Int] = [:]
    private var _externalIds: [String] = []
    private var received: [Int: Int] = [:]
    private var unanswered: [Int: Int] = [:]
    /// Those whose activity the app was told of.
    private var told: Set<Int> = []

    init(_ scenario: UploadScenario) {
        recordings = scenario.recordings
        faults = scenario.faults
        oldServer = scenario.oldServer
        for (index, recording) in recordings.enumerated() {
            losses[index] = recording.lostBefore
            switch recording.before {
            case .waiting: continue
            case let .sent(withId): if withId { names[index] = recording.title.isEmpty ? nil : recording.title }
            case .sentUnheard: if recording.refusal != nil { continue } else { duplicates.insert(index) }
            }
            importing[index] = .some(recording.importedAfter)
        }
    }

    var requests: [String] { lock.withLock { sent } }
    /// The ids the files came with.
    var externalIds: [String] { lock.withLock { _externalIds } }
    var killed: Bool { lock.withLock { killedNow } }
    /// The name of recording [index]'s activity, "" without one; nil while there is no activity.
    func name(_ index: Int) -> String? { lock.withLock { imported.contains(index) ? (names[index] ?? nil) ?? "" : nil } }
    /// Uploads the server took of recording [index], beyond the first and those whose answer was lost.
    func needless(_ index: Int) -> Int { lock.withLock { (received[index] ?? 0) - 1 - (unanswered[index] ?? 0) } }
    func rename(_ index: Int, _ name: String) { lock.withLock { names[index] = name } }
    func lose(_ index: Int) { lock.withLock { forget(index) } }

    private func forget(_ index: Int) {
        importing[index] = nil
        names[index] = nil
        received[index] = nil
        unanswered[index] = nil
        imported.remove(index)
        duplicates.remove(index)
    }

    /// The connection is back, and a killed app starts again. [calm] ends the faults, and lets every import end.
    func reconnect(calm: Bool) {
        lock.withLock {
            offline = false
            killedNow = false
            guard calm else { return }
            faults = [:]
            losses = [:]
            for (index, left) in importing where left != nil { importing[index] = 0 }
        }
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        let (status, text) = try lock.withLock { try answer(request, url) }
        guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil) else {
            throw URLError(.badURL)
        }
        return (Data(text.utf8), response)
    }

    private func answer(_ request: URLRequest, _ url: URL) throws -> (Int, String) {
        if offline { throw URLError(.notConnectedToInternet) }
        for case let (index, left?) in importing {
            if left == 0 { imported.insert(index) }
            importing[index] = max(left - 1, 0)
        }
        let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
        let path = url.path.replacingOccurrences(of: "/api/v1/", with: "")
        let index = recordings.firstIndex { body.contains("<\($0.id)>") }
        sent.append("\(request.httpMethod ?? "") \(index.map { "\(recordings[$0].id).gpx" } ?? path)")
        for (index, number) in losses where number == sent.count && !told.contains(index) { forget(index) }
        let handled: Bool
        switch faults[sent.count] {
        case nil: return index.map { store($0, body) } ?? handle(request, path, url)
        case let .status(status): return (status, "{}")
        case let .dropped(after): handled = after
        case let .killed(after):
            handled = after
            killedNow = true
        }
        offline = true
        if handled {
            if let index { if store(index, body).0 < 300 { unanswered[index, default: 0] += 1 } } else { _ = handle(request, path, url) }
        }
        throw URLError(.networkConnectionLost)
    }

    private func store(_ index: Int, _ body: String) -> (Int, String) {
        if let refusal = recordings[index].refusal { return (refusal, #"{"message":"Refused"}"#) }
        received[index, default: 0] += 1
        // The same file again changes nothing, and neither does its name.
        if importing[index] == nil {
            importing[index] = .some(recordings[index].importedAfter)
            if !oldServer { names[index] = Self.field("name", in: body) }
        }
        if oldServer { return (201, #"{"byteSize":10,"queued":true}"#) }
        guard let id = Self.field("externalId", in: body), id == recordings[index].id else { return (500, "{}") }
        _externalIds.append(id)
        return (201, #"{"byteSize":10,"queued":true,"uploadId":"u\#(index)"}"#)
    }

    static func field(_ name: String, in body: String) -> String? {
        body.components(separatedBy: "name=\"\(name)\"\r\n\r\n").dropFirst().first?.components(separatedBy: "\r\n").first
    }

    private func handle(_ request: URLRequest, _ path: String, _ url: URL) -> (Int, String) {
        if path == "activities" {
            let latest = imported.sorted(by: >).map { #"{"id":"a\#($0)","sport":"run","name":\#(json($0)),"startedAt":"\#(start($0))"}"# }
            return (200, #"{"activities":[\#(latest.joined(separator: ","))],"total":\#(latest.count)}"#)
        }
        guard let index = path.split(separator: "/").last.flatMap({ Int($0.dropFirst()) }) else { return (404, "{}") }
        if path.hasPrefix("uploads/") {
            guard !oldServer, let left = importing[index] else { return (404, "{}") }
            if imported.contains(index) {
                told.insert(index)
                return (
                    200,
                    #"{"status":"\#(duplicates.contains(index) ? "duplicate" : "parsed")","error":null,"activityId":"a\#(index)"}"#
                )
            }
            let failed = left == nil
            return (200, #"{"status":"\#(failed ? "failed" : "queued")","error":\#(failed ? #""no points""# : "null"),"activityId":null}"#)
        }
        if request.httpMethod == "PUT" {
            names[index] = (try? KondisJSON.decoder().decode(ActivityUpdate.self, from: request.httpBody ?? Data()))?.name
        }
        return (200, #"{"id":"a\#(index)","sport":"run","name":\#(json(index)),"startedAt":"\#(start(index))"}"#)
    }

    private func json(_ index: Int) -> String { (names[index] ?? nil).map { #""\#($0)""# } ?? "null" }
    /// Two minutes after the recording at most, as with a slow first GPS point.
    private func start(_ index: Int) -> String {
        KondisDate.string(from: recordings[index].startedAt.addingTimeInterval(Double(index * 37 % 100)))
    }
}

struct RecordingUploadByIdTests {
    private static let accountKey = "https://k.example|u1"

    /// A phone with the recordings of a scenario in its queue, and the server they go to.
    private final class Phone {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let server: UploadServer
        private(set) var queue: RecordingUploadQueue

        init(_ scenario: UploadScenario) async throws {
            server = UploadServer(scenario)
            queue = Self.launch(root)
            try FileManager.default.createDirectory(at: queue.directory, withIntermediateDirectories: true)
            for (index, recording) in scenario.recordings.enumerated() {
                try Data("<\(recording.id)>".utf8).write(to: queue.fileURL("\(recording.id).gpx"))
                var queued = QueuedRecording(
                    localActivityId: recording.id,
                    accountKey: accountKey,
                    gpxFileName: "\(recording.id).gpx",
                    title: recording.title,
                    sport: "run",
                    startedAt: KondisDate.string(from: recording.startedAt)
                )
                if case let .sent(withId) = recording.before {
                    queued.uploadStarted = true
                    queued.uploadId = withId ? "u\(index)" : nil
                }
                try await queue.enqueue(queued)
            }
        }

        deinit { try? FileManager.default.removeItem(at: root) }

        private static func launch(_ root: URL) -> RecordingUploadQueue {
            RecordingUploadQueue(
                directory: root.appendingPathComponent("recordings"),
                store: JSONFileStore(url: root.appendingPathComponent("queue.json")),
                matchAttempts: 4,
                matchDelay: .zero
            )
        }

        func restart() { queue = Self.launch(root) }

        @discardableResult
        func sync(_ signedIn: @escaping @Sendable () -> Bool = { true }) async -> Bool {
            let server = server
            return await queue.sync(accountKey: accountKey) {
                guard signedIn() else { throw KondisError("Signed out") }
                return try KondisAPI(root: "https://k.example", accessToken: "t", transport: server)
            }
        }

        /// What is queued, oldest first.
        func left() async -> [QueuedRecording] { await queue.queued(accountKey: accountKey).reversed() }
        func hasUnsent() async -> Bool { await queue.hasUnsent(accountKey: accountKey) }
        func hasFile(_ id: String) -> Bool { FileManager.default.fileExists(atPath: queue.fileURL("\(id).gpx").path) }
        func activity(_ id: String) async -> String? { await queue.uploadedActivityId(localActivityId: id) }
    }

    private static func recordings(_ ids: String..., change: (inout UploadScenario.Recording) -> Void = { _ in }) -> UploadScenario {
        UploadScenario(recordings: ids.enumerated().map { index, id in
            var recording = UploadScenario.Recording(id: id)
            // All within the time in which one could be taken for another.
            recording.startedAt += Double(index) * 60
            change(&recording)
            return recording
        })
    }

    @Test func allAreSentBeforeTheirActivitiesAreLookedForById() async throws {
        let phone = try await Phone(Self.recordings("a", "b", "c"))

        #expect(await !phone.sync())

        // One request for each file, and one for its activity, which got its name with the file.
        #expect(phone.server.requests == [
            "POST a.gpx", "POST b.gpx", "POST c.gpx", "GET uploads/u0", "GET uploads/u1", "GET uploads/u2",
        ])
        for (index, id) in ["a", "b", "c"].enumerated() {
            #expect(await phone.activity(id) == "a\(index)")
            #expect(phone.server.name(index) == "Run")
            #expect(!phone.hasFile(id))
        }
    }

    @Test func eachUploadIsStoredBeforeTheNextRequest() async throws {
        let scenario = Self.recordings("a", "b", "c")
        for request in 1 ... 6 {
            var dying = scenario
            dying.faults = [request: .killed(handled: true)]
            let phone = try await Phone(dying)
            await phone.sync()
            let uploads = min(request - 1, 3)
            #expect(await phone.left().filter { $0.uploadId != nil }.count == uploads - max(request - 4, 0))
            phone.restart()
            phone.server.reconnect(calm: false)
            #expect(await !phone.sync())
            // Only the file whose answer was lost goes again, and the server knows it by its id.
            #expect(phone.server.requests.filter { $0.hasPrefix("POST") }.count == (request <= 3 ? 4 : 3))
        }
    }

    @Test func aFailedImportKeepsTheFileUntilTheServerMakesAnActivityOfIt() async throws {
        let phone = try await Phone(Self.recordings("bad", "good") { if $0.id == "bad" { $0.importedAfter = nil } })

        #expect(await phone.sync())
        #expect(await phone.left().map(\.id) == ["bad"])
        #expect(await phone.left().map(\.refusal) == ["no points"])
        #expect(phone.hasFile("bad"))
        #expect(await phone.activity("good") == "a1")
        // It is asked for once from now on, and never sent again.
        let before = phone.server.requests.count
        #expect(await phone.sync())
        #expect(phone.server.requests.dropFirst(before) == ["GET uploads/u0"])
        #expect(phone.hasFile("bad"))
    }

    @Test func aFileTheServerHadAlreadyIsNamedUnlessItWasRenamed() async throws {
        for renamed in [false, true] {
            let phone = try await Phone(Self.recordings("a") { $0.before = .sentUnheard })
            if renamed { phone.server.rename(0, "On the web") }

            #expect(await !phone.sync())

            #expect(phone.server.requests == ["POST a.gpx", "GET uploads/u0", "GET activities/a0"] + (renamed ? [] : ["PUT activities/a0"]))
            #expect(phone.server.name(0) == (renamed ? "On the web" : "Run"))
        }
    }

    @Test func aRefusedFileDoesNotKeepLaterOnesFromBeingSent() async throws {
        for refusal in [400, 403, 413, 415, 422, 500] {
            let phone = try await Phone(Self.recordings("a", "b") { if $0.id == "a" { $0.refusal = refusal } })
            #expect(await phone.sync())
            #expect(await phone.left().map(\.uploadStarted) == [false])
            #expect(await phone.left().map(\.refusal) == ["HTTP \(refusal): Refused"])
            #expect(phone.hasFile("a"))
            #expect(await phone.activity("b") == "a1")
        }
        // Without a server or a sign-in, the others would fail as well.
        for refusal in [401, 429, 502, 503] {
            let phone = try await Phone(Self.recordings("a", "b") { if $0.id == "a" { $0.refusal = refusal } })
            #expect(await phone.sync())
            #expect(phone.server.requests == ["POST a.gpx"])
        }
    }

    @Test func aFileTheServerLostIsSentAgainAndNotTakenForAnother() async throws {
        // The other one's activity has the same name, and starts within the time to be taken for this one's.
        let phone = try await Phone(Self.recordings("a", "b") { $0.before = .sent(withId: true) })
        phone.server.lose(0)

        #expect(await phone.sync())

        #expect(phone.server.requests == ["GET uploads/u0", "GET uploads/u1"])
        #expect(await phone.activity("a") == nil)
        #expect(await phone.activity("b") == "a1")
        #expect(phone.hasFile("a"))
        #expect(await phone.hasUnsent())

        #expect(await !phone.sync())
        #expect(phone.server.requests.dropFirst(2) == ["POST a.gpx", "GET uploads/u0"])
        #expect(await phone.activity("a") == "a0")
        #expect(phone.server.name(0) == "Run")
    }

    @Test func openingTheAppLooksForWhatTheServerIsStillImporting() async throws {
        let phone = try await Phone(Self.recordings("a") { $0.importedAfter = 6 })
        #expect(await phone.hasUnsent())
        // The last look comes before the import is done.
        #expect(await phone.sync())
        #expect(await phone.left().map(\.uploadStarted) == [true])
        #expect(await phone.hasUnsent())

        let failing = try await Phone(Self.recordings("a") { $0.importedAfter = nil })
        #expect(await failing.sync())
        #expect(await !failing.hasUnsent())
    }

    @Test func aRecordingSavedAgainIsOneActivity() async throws {
        let recording = RecordingState(liveSessionId: UUID().uuidString)
        let id = QueuedRecording.localActivityId(of: recording)
        #expect(QueuedRecording.localActivityId(of: recording) == id)
        // Recordings from app versions that did not name them are still told from one another.
        #expect(QueuedRecording.localActivityId(of: RecordingState()) != QueuedRecording.localActivityId(of: RecordingState()))

        var scenario = Self.recordings(id) { $0.importedAfter = 6 }
        scenario.faults = [2: .killed(handled: false)]
        let phone = try await Phone(scenario)
        #expect(await phone.sync())
        phone.restart()
        phone.server.reconnect(calm: true)
        // The review came back, and was saved once more.
        var saved = try #require(await phone.left().first)
        saved.uploadStarted = false
        saved.uploadId = nil
        try await phone.queue.enqueue(saved)

        #expect(await !phone.sync())
        #expect(phone.server.externalIds == [id, id])
        #expect(await phone.activity(id) == "a0")
    }

    @Test func aQueueFromAnOlderVersionIsRead() throws {
        let stored = #"[{"localActivityId":"local-1","accountKey":"k","gpxFileName":"1.gpx","title":"Run","sport":"run","#
            + #""startedAt":"2026-08-13T06:00:00.000Z","distanceMeters":1,"elapsedSeconds":2,"uploadStarted":true}]"#
        let queue = try KondisJSON.decoder().decode([QueuedRecording].self, from: Data(stored.utf8))
        #expect(queue.map(\.uploadStarted) == [true])
        #expect(queue.map(\.uploadId) == [nil])
    }

    @Test func theNameFitsTheServersLimit() async throws {
        for (title, name) in [
            (" Run ", "Run"), ("  ", nil), (String(repeating: "å", count: 201), String(repeating: "å", count: 200)),
            (String(repeating: "🏃", count: 101), String(repeating: "🏃", count: 100)),
        ] {
            let phone = try await Phone(Self.recordings("a") { $0.title = title })
            #expect(await !phone.sync())
            #expect(phone.server.name(0) == name ?? "")
        }
    }

    /// The API stops when the account does: what is left waits for the account to come back.
    @Test func whatIsLeftWhenTheAccountIsSignedOutWaitsForIt() async throws {
        for allowed in 0 ... 4 {
            let phone = try await Phone(Self.recordings("a", "b"))
            let server = phone.server
            #expect(await phone.sync { server.requests.count < allowed } == (allowed < 4))
            #expect(await phone.left().count == [2, 2, 2, 1, 0][allowed])
            await phone.sync()
            #expect(await phone.left().isEmpty)
            #expect(server.requests.filter { $0.hasPrefix("POST") } == ["POST a.gpx", "POST b.gpx"])
        }
    }

    /// Where the recordings ended up: what is left on the phone, and the names of the activities on the server.
    private struct Outcome: Equatable {
        var unsent: Set<String> = []
        var unfound: Set<String> = []
        var names: [String: String] = [:]
    }

    /// Syncs through the faults of [scenario] and then, on a good connection, until nothing changes. Returns the end
    /// and everything that went wrong with a recording on the way.
    private func play(_ scenario: UploadScenario) async throws -> (Outcome, [String]) {
        let phone = try await Phone(scenario)
        var problems: [String] = []
        for round in 0 ..< 8 {
            phone.server.reconnect(calm: round >= 5)
            await phone.sync()
            let left = await Set(phone.left().map(\.id))
            for (index, recording) in scenario.recordings.enumerated() {
                let id = recording.id, name = phone.server.name(index), hasFile = phone.hasFile(id)
                if left.contains(id) != hasFile { problems.append("\(id): queued \(!hasFile), file \(hasFile)") }
                if !hasFile, name == nil { problems.append("\(id): deleted before it was an activity") }
                if !hasFile, name != recording.title { problems.append("\(id): not named") }
                if let name, !name.isEmpty, name != recording.title { problems.append("\(id): named \(name)") }
                if let found = await phone.activity(id), found != "a\(index)" { problems.append("\(id): taken for \(found)") }
                if phone.server.needless(index) > 0 { problems.append("\(id): sent again") }
            }
            if phone.server.killed { phone.restart() }
        }
        var outcome = Outcome()
        for left in await phone.left() {
            if left.uploadStarted { outcome.unfound.insert(left.id) } else { outcome.unsent.insert(left.id) }
        }
        for (index, recording) in scenario.recordings.enumerated() { outcome.names[recording.id] = phone.server.name(index) }
        return (outcome, problems)
    }

    @Test(arguments: [false, true])
    func everyRecordingBecomesItsOwnActivityWhateverFails(closeStarts: Bool) async throws {
        for seed in UInt64(0) ..< 60 {
            let scenario = UploadScenario(seed: seed, closeStarts: closeStarts)
            let (outcome, problems) = try await play(scenario)
            #expect(problems.isEmpty, "seed \(seed)")
            var expected = Outcome()
            for recording in scenario.recordings {
                var wasSent = false
                if case .sent = recording.before { wasSent = true }
                if recording.refusal != nil, !wasSent {
                    expected.unsent.insert(recording.id)
                } else if recording.importedAfter == nil {
                    expected.unfound.insert(recording.id)
                } else {
                    expected.names[recording.id] = recording.title
                }
            }
            #expect(outcome == expected, "seed \(seed)")
        }
    }
}
