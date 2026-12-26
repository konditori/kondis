import UIKit
import XCTest

/// Opens an activity from the feed and checks that its map, full-screen map, splits and elevation chart show,
/// whether the server sends the smaller answer this app asks for or is too old to know it.
final class ActivityTests: XCTestCase {
    private var server: StubServer!
    /// Signalled when the track with every point may go out.
    private let recordedTrackMaySend = DispatchSemaphore(value: 0)

    override func setUp() {
        continueAfterFailure = false
    }

    override func tearDown() {
        recordedTrackMaySend.signal()
        server?.stop()
    }

    @MainActor
    func testTheSmallerAnswerShowsTheWholePage() throws {
        let maySend = recordedTrackMaySend
        let app = try openActivity { request in
            switch request.query {
            case "track=simplified&analysis=profile":
                return .ok(Self.smallerAnswer)
            case "analysis=none":
                _ = maySend.wait(timeout: .now() + 120)
                return .ok(Self.recordedTrackAnswer)
            default:
                return .notFound
            }
        }
        openMap(app)
        wait("the simplified track alone on the full-screen map") {
            self.showsRoute(app, in: Self.line) && !self.showsRoute(app, in: Self.detour)
        }
        recordedTrackMaySend.signal()
        wait("the recorded track on the full-screen map") { self.showsRoute(app, in: Self.detour) }
        closeMapAndCheckTheRest(app)
    }

    @MainActor
    func testAnOlderServerShowsTheWholePage() throws {
        let app = try openActivity { _ in .ok(Self.wholeAnswer) }
        openMap(app)
        wait("the recorded track on the full-screen map") { self.showsRoute(app, in: Self.detour) }
        closeMapAndCheckTheRest(app)
    }

    // MARK: Steps

    /// Signs in to a server that answers the activity with [answer], and opens the activity from the feed.
    @MainActor
    private func openActivity(
        answer: @escaping @Sendable (StubServer.Request) -> StubServer.Response
    ) throws -> XCUIApplication {
        server = try StubServer { request in
            if request.method == "GET", request.path == "/api/v1/activities/a1" { return answer(request) }
            return StubServer.signInAnswer(request) ?? .notFound
        }
        let app = try launchAndEnterServer(server.start())
        signIn(app, password: "correct horse")
        let card = activityCard(app)
        let feedShown = card.waitForExistence(timeout: 20)
        XCTAssertTrue(feedShown)
        let map = routeMap(app)
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        wait("the activity's page", timeout: 60) {
            if map.exists { return true }
            // iOS may offer to save the password, on top of the feed.
            for button in [app.buttons["Not Now"], system.buttons["Not Now"]] where button.exists {
                button.tap()
            }
            if card.exists, card.isHittable { card.tap() }
            return map.waitForExistence(timeout: 5)
        }
        wait("the route on the page's map") {
            let frame = map.frame
            let screen = app.frame
            return self.showsRoute(app, in: frame.minY / screen.height ... frame.maxY / screen.height)
        }
        return app
    }

    @MainActor
    private func openMap(_ app: XCUIApplication) {
        routeMap(app).tap()
        let shown = element(app, id: "map-viewer-close", label: "Back to activity").waitForExistence(timeout: 20)
        XCTAssertTrue(shown)
    }

    @MainActor
    private func closeMapAndCheckTheRest(_ app: XCUIApplication) {
        let close = element(app, id: "map-viewer-close", label: "Back to activity")
        close.tap()
        wait("the activity's page again") { !close.exists }
        // The heart rates stand nowhere else on the page.
        let parts = [
            ("The first split", app.staticTexts["151"]),
            ("The second split", app.staticTexts["163"]),
            ("The chart", element(app, id: "activity-elevation-profile", label: "Elevation by distance")),
        ]
        for (name, part) in parts {
            var swipes = 0
            while !part.waitForExistence(timeout: 1), swipes < 8 {
                app.swipeUp()
                swipes += 1
            }
            let shown = part.exists
            XCTAssertTrue(shown, "\(name) did not appear")
        }
    }

    @MainActor
    private func routeMap(_ app: XCUIApplication) -> XCUIElement {
        element(app, id: "activity-route-map", label: "Activity route map")
    }

    @MainActor
    private func element(_ app: XCUIApplication, id: String, label: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ OR label == %@", id, label)).firstMatch
    }

    @MainActor
    private func wait(_ what: String, timeout: TimeInterval = 30, until condition: @MainActor () -> Bool) {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            guard Date() < deadline else {
                let requests = server.requests.map { "\($0.method) \($0.path)?\($0.query)" }
                XCTFail("Waited in vain for \(what); the app asked for \(requests)")
                return
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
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

    private static let smallerAnswer = answer(
        track: simplified,
        analysis: #"{"splits":\#(splits),"profile":\#(profile),"route":[]}"#
    )
    private static let recordedTrackAnswer = answer(track: recorded, analysis: "null")
    private static let wholeAnswer = answer(
        track: recorded,
        analysis: #"{"splits":\#(splits),"profile":\#(profile),"route":[{"time":0,"coordinate":[18.49,56]}]}"#
    )

    private static func answer(track: String, analysis: String) -> String {
        StubServer.activity(
            #""track":{"type":"LineString","coordinates":\#(track)},"analysis":\#(analysis),"heatmapRoute":null,"#
        )
    }
}
