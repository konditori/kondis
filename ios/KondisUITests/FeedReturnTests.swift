import XCTest

/// Leaves the app and comes back: at the start of the feed what is new shows by itself, and further down the feed stays
/// as it is. The You tab shows it on each visit too.
final class FeedReturnTests: XCTestCase {
    private var server: StubServer!
    private let feed = Feed()

    override func setUp() {
        continueAfterFailure = false
    }

    override func tearDown() {
        for request in server?.requests ?? [] { print("Asked for", request.method, request.path, request.query) }
        server?.stop()
    }

    @MainActor
    func testComingBackShowsWhatIsNewOnlyAtTheStart() throws {
        server = try StubServer { [feed] request in
            if (request.method, request.path) == ("GET", "/api/v1/feed") { return .ok(feed.page) }
            return StubServer.signInAnswer(request) ?? .notFound
        }
        // A feed counts as new for a minute; here it never does.
        let app = try launchAndEnterServer(server.start(), arguments: ["-kondis-feed-is-old"])
        signIn(app, password: "correct horse")
        let first = card(app, 20)
        wait("the feed", in: app) {
            self.declineToSaveThePassword(app)
            return first.exists && first.isHittable
        }

        feed.newest = 21
        leaveAndComeBack(app)
        let new = card(app, 21)
        wait("the new activity above the others", in: app) {
            self.declineToSaveThePassword(app)
            return new.exists && new.isHittable && first.exists && new.frame.minY < first.frame.minY
        }

        let reading = scrollDown(app)
        let place = restingPlace(of: reading, in: app)
        let loads = feedLoads
        feed.newest = 22
        leaveAndComeBack(app)
        wait("the card that was read where it was", in: app) {
            reading.exists && reading.isHittable && abs(reading.frame.minY - place) < 2
        }
        // The You tab asks for its log after anything that the feed asked for when the app came back.
        let row = app.descendants(matching: .any).matching(identifier: "profile-log-a1").firstMatch
        wait("the log on the You tab", in: app) {
            if row.exists { return true }
            self.attempt { app.tabBars.buttons["You"].tap() }
            return row.waitForExistence(timeout: 10)
        }
        XCTAssertEqual(feedLoads, loads, "The feed was loaded again under somebody who had scrolled down")
    }

    @MainActor
    func testTheYouTabShowsWhatIsNewOnEachVisitAndReturn() throws {
        server = try StubServer { [feed] request in
            if request.method == "GET", ["/api/v1/feed", "/api/v1/people/u1/activities"].contains(request.path) {
                return .ok(feed.page)
            }
            return StubServer.signInAnswer(request) ?? .notFound
        }
        let app = try launchAndEnterServer(server.start(), arguments: ["-kondis-feed-is-old"])
        signIn(app, password: "correct horse")
        openTab("You", until: logRow(app, 20), in: app)

        // The log's rows have the names that the feed's cards have, so the log must be gone too.
        openTab("Home", until: card(app, 20), without: logRow(app, 20), in: app)
        feed.newest = 21
        openTab("You", until: logRow(app, 21), in: app)

        feed.newest = 22
        leaveAndComeBack(app)
        let new = logRow(app, 22), last = logRow(app, 21)
        wait("the new activity above the others", in: app) {
            new.exists && new.isHittable && last.exists && new.frame.minY < last.frame.minY
        }
    }

    // MARK: Steps

    private var feedLoads: Int { server.requests.filter { $0.path == "/api/v1/feed" }.count }

    @MainActor
    private func card(_ app: XCUIApplication, _ number: Int) -> XCUIElement {
        activityCard(app, name: Feed.name(number))
    }

    @MainActor
    private func logRow(_ app: XCUIApplication, _ number: Int) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "profile-log-\(Feed.id(number))").firstMatch
    }

    @MainActor
    private func openTab(
        _ name: String,
        until element: XCUIElement,
        without other: XCUIElement? = nil,
        in app: XCUIApplication
    ) {
        func isOpen() -> Bool {
            if let other, other.exists, other.isHittable { return false }
            return element.exists && element.isHittable
        }
        wait("\(element) on the \(name) tab", in: app) {
            self.declineToSaveThePassword(app)
            if isOpen() { return true }
            self.attempt { app.tabBars.buttons[name].tap() }
            return self.comes(true: isOpen, within: 10)
        }
    }

    @MainActor
    private func leaveAndComeBack(_ app: XCUIApplication) {
        XCUIDevice.shared.press(.home)
        wait("the app to go to the background", in: app) {
            app.state == .runningBackground || app.state == .runningBackgroundSuspended
        }
        app.activate()
        wait("the app to come back", in: app) { app.state == .runningForeground }
    }

    /// Scrolls until the feed's first cards are gone, and returns a card in the middle of the screen.
    @MainActor
    private func scrollDown(_ app: XCUIApplication) -> XCUIElement {
        var found: XCUIElement?
        wait("a card further down", in: app) {
            let start = self.card(app, 21)
            let middle = app.frame.height * 0.3 ... app.frame.height * 0.7
            found = (2 ... 16).map { self.card(app, $0) }.first {
                $0.exists && $0.isHittable && middle.contains($0.frame.midY)
            }
            if found != nil, !(start.exists && start.isHittable) { return true }
            self.attempt { app.swipeUp() }
            return false
        }
        return found ?? card(app, 1)
    }

    /// Where the top of [card] is once it has stopped moving.
    @MainActor
    private func restingPlace(of card: XCUIElement, in app: XCUIApplication) -> CGFloat {
        var place = CGFloat.infinity
        wait("the feed to stop scrolling", in: app) {
            guard card.exists else { return false }
            defer { place = card.frame.minY }
            return card.frame.minY == place
        }
        return place
    }
}

/// The feed of the stub server, which answers on a queue of its own while the test adds to it.
private final class Feed: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 20

    var newest: Int {
        get { lock.withLock { count } }
        set { lock.withLock { count = newValue } }
    }

    /// All of it on one page. The activities start at the same time, so the app sorts them by their ids.
    var page: String {
        let newest = newest
        let activities = (1 ... newest).reversed().map {
            StubServer.activity(id: Self.id($0), name: Self.name($0))
        }
        return #"{"activities":[\#(activities.joined(separator: ","))],"nextCursor":null,"total":\#(newest)}"#
    }

    static func id(_ number: Int) -> String { String(format: "run-%02d", number) }

    static func name(_ number: Int) -> String { String(format: "Run number %02d", number) }
}
