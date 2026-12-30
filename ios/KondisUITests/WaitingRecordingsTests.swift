import XCTest

/// Opens the app with finished recordings waiting, and closes it while the server imports them: the app sends each
/// once, all before it asks what became of the first, and takes them off the feed by itself when it is opened again.
final class WaitingRecordingsTests: XCTestCase {
    private var server: StubServer!

    override func setUp() {
        continueAfterFailure = false
    }

    override func tearDown() {
        for request in server?.requests ?? [] { print("Asked for", request.method, request.path) }
        server?.stop()
    }

    @MainActor
    func testWaitingRecordingsAreSentOnceAlthoughTheAppIsClosed() throws {
        let uploads = Uploads()
        server = try StubServer { uploads.answer($0) ?? StubServer.signInAnswer($0) ?? .notFound }
        let app = try launchAndEnterServer(server.start())
        signIn(app, password: "correct horse")
        waitForTheFeed(app)

        app.terminate()
        app.launchArguments.removeAll { $0 == "-kondis-reset" }
        let signedIn = app.launchArguments
        app.launchArguments += ["-kondis-queue-recordings", "3"]
        app.launch()
        let card = app.staticTexts["3 activities waiting to sync"]
        wait("the recordings on the feed", in: app) {
            self.declineToSaveThePassword(app)
            return card.waitForExistence(timeout: 5)
        }

        // The network was there all along, so nothing but opening the app tells that the server is back.
        uploads.comeBack()
        wait("the app to ask for the first upload", in: app) {
            XCUIDevice.shared.press(.home)
            self.attempt { app.activate() }
            return self.comes(true: { !uploads.asked.isEmpty }, within: 50)
        }
        XCTAssertEqual(uploads.sentBeforeFirstQuestion, 3, "Not all were sent before the first was asked for")
        app.terminate()

        uploads.importAll()
        app.launchArguments = signedIn
        app.launch()
        waitForTheFeed(app)
        let waiting = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'waiting to sync'")).firstMatch
        wait("the recordings to leave the feed", in: app) { uploads.found.count == 3 && !waiting.exists }
        XCTAssertEqual(uploads.sent.count, 3, "A recording was sent again")
        XCTAssertEqual(Set(uploads.sent), uploads.found)
    }

    @MainActor
    private func waitForTheFeed(_ app: XCUIApplication) {
        wait("the feed", in: app) {
            self.declineToSaveThePassword(app)
            return self.activityCard(app).waitForExistence(timeout: 5)
        }
    }
}

/// What a server does with activity files: away at first, then taking them, and importing them when told to.
private final class Uploads: @unchecked Sendable {
    private let lock = NSLock()
    private var away = true
    private var imported = false
    private var _sent: [String] = []
    private var _asked: [String] = []
    private var _found: Set<String> = []
    private var _sentBeforeFirstQuestion = 0

    /// The files' own ids, in the order they came.
    var sent: [String] { lock.withLock { _sent } }
    /// The uploads the app asked for.
    var asked: [String] { lock.withLock { _asked } }
    /// Those it was told the activity of.
    var found: Set<String> { lock.withLock { _found } }
    var sentBeforeFirstQuestion: Int { lock.withLock { _sentBeforeFirstQuestion } }

    func comeBack() { lock.withLock { away = false } }
    func importAll() { lock.withLock { imported = true } }

    func answer(_ request: StubServer.Request) -> StubServer.Response? {
        lock.withLock {
            if request.path == "/api/v1/upload/activity" {
                guard !away else { return StubServer.Response(status: 503, json: #"{"message":"Away"}"#) }
                let parts = request.body.components(separatedBy: "name=\"externalId\"\r\n\r\n")
                guard parts.count == 2, let id = parts[1].components(separatedBy: "\r\n").first else {
                    return StubServer.Response(status: 400, json: #"{"message":"No externalId"}"#)
                }
                _sent.append(id)
                return .ok(#"{"byteSize":1,"queued":true,"uploadId":"\#(id)"}"#)
            }
            guard request.path.hasPrefix("/api/v1/uploads/") else { return nil }
            let id = String(request.path.dropFirst("/api/v1/uploads/".count))
            if _asked.isEmpty { _sentBeforeFirstQuestion = _sent.count }
            _asked.append(id)
            guard imported else { return .ok(#"{"status":"processing","error":null,"activityId":null}"#) }
            _found.insert(id)
            return .ok(#"{"status":"parsed","error":null,"activityId":"a-\#(id)"}"#)
        }
    }
}
