import UIKit
import XCTest

/// Opens activities from the feed and checks that the map, the full-screen map, the splits and the elevation
/// chart show, whether the server sends the smaller answer this app asks for or is too old to know it. One test
/// opens both, because signing in takes longer than all the rest. The first shows as the feed has it, while the
/// server fails and until it refuses the activity.
final class ActivityTests: XCTestCase {
    private var server: StubServer!

    override func setUp() {
        continueAfterFailure = false
    }

    override func tearDown() {
        for request in server?.requests ?? [] { print("Asked for", request.method, request.path, request.query) }
        server?.stop()
    }

    @MainActor
    func testAnActivityShowsItsWholePage() throws {
        let recordedTrackIsThere = Switch()
        let detailIsRefused = Switch()
        let detailIsThere = Switch()
        server = try StubServer { request in
            switch (request.method, request.path, request.query) {
            case ("GET", "/api/v1/feed", _), ("GET", "/api/v1/activities", _):
                .ok(Self.feed)
            case ("GET", "/api/v1/activities/new", "track=simplified&analysis=profile"):
                if detailIsThere.isOn {
                    .ok(Self.smallerAnswer)
                } else if detailIsRefused.isOn {
                    .notFound
                } else {
                    StubServer.Response(status: 503, json: #"{"message":"Busy","statusCode":503}"#)
                }
            case ("GET", "/api/v1/activities/new", "analysis=none") where recordedTrackIsThere.isOn:
                .ok(Self.recordedTrackAnswer)
            // Older servers ignore what follows the question mark.
            case ("GET", "/api/v1/activities/old", _):
                .ok(Self.wholeAnswer)
            default:
                StubServer.signInAnswer(request) ?? .notFound
            }
        }
        let app = try launchAndEnterServer(server.start())
        signIn(app, password: "correct horse")

        open(app, Self.newServersName)
        checkFeedCopy(app, refuse: detailIsRefused, answer: detailIsThere)
        openMap(app)
        wait("the simplified track alone on the full-screen map", in: app) {
            self.showsRoute(app, in: Self.line) && !self.showsRoute(app, in: Self.detour)
        }
        closeMap(app)
        recordedTrackIsThere.turnOn()
        openMap(app)
        wait("the recorded track on the full-screen map", in: app) { self.showsRoute(app, in: Self.detour) }
        closeMap(app)
        checkSplitsAndChart(app)

        let oldServersCard = activityCard(app, name: Self.oldServersName)
        wait("the feed again", in: app) {
            if oldServersCard.exists, oldServersCard.isHittable { return true }
            self.attempt { app.navigationBars.buttons.element(boundBy: 0).tap() }
            return oldServersCard.waitForExistence(timeout: 5)
        }
        open(app, Self.oldServersName)
        openMap(app)
        wait("the older server's track on the full-screen map", in: app) { self.showsRoute(app, in: Self.detour) }
        closeMap(app)
        checkSplitsAndChart(app)
    }

    // MARK: Steps

    @MainActor
    private func open(_ app: XCUIApplication, _ name: String) {
        let card = activityCard(app, name: name)
        let map = routeMap(app)
        wait("the page of \(name)", in: app) {
            if map.exists { return true }
            self.declineToSaveThePassword(app)
            if card.exists, card.isHittable { self.attempt { card.tap() } }
            return map.waitForExistence(timeout: 5)
        }
        wait("the route on the map of \(name)", in: app) {
            let frame = map.frame
            let screen = app.frame
            return self.showsRoute(app, in: frame.minY / screen.height ... frame.maxY / screen.height)
        }
    }

    /// The page has only the feed's copy, since the server fails. It cannot be changed, goes when the server refuses
    /// the activity, and gives way to the detail.
    @MainActor
    private func checkFeedCopy(_ app: XCUIApplication, refuse: Switch, answer: Switch) {
        // The title in the bar shows however far the page is scrolled.
        let title = app.navigationBars.staticTexts[Self.newServersName]
        let retry = element(app.buttons, id: "activity-retry", label: "Try again")
        let menu = element(app.buttons, id: "activity-more-options", label: "More options")
        let refusal = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "HTTP 404")).firstMatch
        wait("the error below the feed's copy", in: app) {
            if title.exists, retry.exists, retry.isHittable { return true }
            self.attempt { app.swipeUp() }
            return false
        }
        let canBeChanged = menu.exists
        XCTAssertFalse(canBeChanged, "The feed's copy can be changed")
        refuse.turnOn()
        wait("the refusal without the feed's copy", in: app) {
            if refusal.exists, !title.exists { return true }
            self.attempt { if retry.exists { retry.tap() } }
            return false
        }
        answer.turnOn()
        wait("the detail, which can be changed", in: app) {
            if self.routeMap(app).exists, menu.exists { return true }
            self.attempt { if retry.exists { retry.tap() } }
            return menu.waitForExistence(timeout: 5)
        }
    }

    @MainActor
    private func openMap(_ app: XCUIApplication) {
        let close = closeButton(app)
        wait("the full-screen map", in: app) {
            if close.exists { return true }
            self.declineToSaveThePassword(app)
            self.attempt { self.routeMap(app).tap() }
            return close.waitForExistence(timeout: 5)
        }
    }

    @MainActor
    private func closeMap(_ app: XCUIApplication) {
        let close = closeButton(app)
        wait("the full-screen map to close", in: app) {
            if !close.exists { return true }
            self.attempt { close.tap() }
            return close.waitForNonExistence(timeout: 5)
        }
    }

    @MainActor
    private func checkSplitsAndChart(_ app: XCUIApplication) {
        // The heart rates stand nowhere else on the page.
        let parts = [
            ("the first split", app.staticTexts["151"]),
            ("the second split", app.staticTexts["163"]),
            ("the chart", element(
                app.descendants(matching: .any), id: "activity-elevation-profile", label: "Elevation by distance"
            )),
        ]
        for (name, part) in parts {
            wait("\(name) on the page", in: app) {
                if part.waitForExistence(timeout: 1) { return true }
                self.attempt { app.swipeUp() }
                return false
            }
        }
    }

    @MainActor
    private func routeMap(_ app: XCUIApplication) -> XCUIElement {
        // The feed's cards have maps with the same label, but theirs are no buttons.
        element(app.buttons, id: "activity-route-map", label: "Activity route map")
    }

    @MainActor
    private func closeButton(_ app: XCUIApplication) -> XCUIElement {
        element(app.buttons, id: "map-viewer-close", label: "Back to activity")
    }

    @MainActor
    private func element(_ elements: XCUIElementQuery, id: String, label: String) -> XCUIElement {
        elements.matching(NSPredicate(format: "identifier == %@ OR label == %@", id, label)).firstMatch
    }

    /// Whether the route's line is drawn between two heights of the screen, given as parts of its height.
    @MainActor
    private func showsRoute(_ app: XCUIApplication, in heights: ClosedRange<CGFloat>) -> Bool {
        guard let screen = XCUIScreen.main.screenshot().image.cgImage else { return false }
        let band = CGRect(
            x: 0,
            y: CGFloat(screen.height) * heights.lowerBound,
            width: CGFloat(screen.width),
            height: CGFloat(screen.height) * (heights.upperBound - heights.lowerBound)
        ).integral
        guard let part = screen.cropping(to: band), let colors = CGColorSpace(name: CGColorSpace.sRGB) else { return false }
        // A pixel for each point is enough to see a line four points wide.
        let scale = CGFloat(screen.width) / app.frame.width
        let width = Int(CGFloat(part.width) / scale)
        let height = Int(CGFloat(part.height) / scale)
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = bytes.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: colors,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(part, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return false }
        // Palette.routeOnMap is 169, 67, 14.
        let routePixels = stride(from: 0, to: bytes.count, by: 4).filter { at in
            (140 ... 200).contains(bytes[at]) && (40 ... 95).contains(bytes[at + 1]) && bytes[at + 2] < 55
        }
        return routePixels.count > 60
    }

    // MARK: What the server sends

    /// Where the full-screen map shows the straight line that is the simplified track, and north of it the
    /// detour that only the recorded track has. Both are at sea, where the map has no other lines.
    private static let line: ClosedRange<CGFloat> = 0.44 ... 0.6
    private static let detour: ClosedRange<CGFloat> = 0.26 ... 0.43

    private static let newServersName = "Run on a new server"
    private static let oldServersName = "Run on an old server"
    /// The one opened first is last, since its card has a map, which would push another below it off the screen.
    private static let feed = """
    {"activities":[\(StubServer.activity(id: "old", name: oldServersName)),
    \(StubServer.activity(id: "new", name: newServersName, more(track: simplified, analysis: "null")))],
    "nextCursor":null,"total":2}
    """

    private static let simplified = "[[18.49,56],[18.51,56]]"
    private static let recorded = "[[18.49,56],[18.495,56],[18.495,56.0045],[18.505,56.0045],[18.505,56],[18.51,56]]"
    private static let splits = """
    [{"distance":1000,"elapsedTime":300,"startTime":0,"endTime":300,"avgHr":151,"elevationChange":2},
    {"distance":1000,"elapsedTime":320,"startTime":300,"endTime":620,"avgHr":163,"elevationChange":-2}]
    """
    private static let profile = """
    [{"distance":0,"time":0,"altitude":3,"heartRate":150},{"distance":1000,"time":300,"altitude":9,"heartRate":152},
    {"distance":2000,"time":620,"altitude":4,"heartRate":163}]
    """

    private static let smallerAnswer = StubServer.activity(id: "new", name: newServersName, more(
        track: simplified,
        analysis: #"{"splits":\#(splits),"profile":\#(profile),"route":[]}"#
    ))
    private static let recordedTrackAnswer = StubServer.activity(id: "new", name: newServersName, more(
        track: recorded,
        analysis: "null"
    ))
    private static let wholeAnswer = StubServer.activity(id: "old", name: oldServersName, more(
        track: recorded,
        analysis: #"{"splits":\#(splits),"profile":\#(profile),"route":[{"time":0,"coordinate":[18.49,56]}]}"#
    ))

    private static func more(track: String, analysis: String) -> String {
        #""track":{"type":"LineString","coordinates":\#(track)},"analysis":\#(analysis),"heatmapRoute":null,"#
    }
}

/// Something the test turns on while the stub server, on its own queue, looks at it.
private final class Switch: @unchecked Sendable {
    private let lock = NSLock()
    private var on = false

    var isOn: Bool { lock.withLock { on } }

    func turnOn() { lock.withLock { on = true } }
}
