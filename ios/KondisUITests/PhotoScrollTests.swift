import UIKit
import XCTest

/// Scrolls to the end of a feed whose photos the server keeps back, and to the top again once it sends them. The first
/// photo's download has been stopped by then, so it has to be asked for once more before it can show.
final class PhotoScrollTests: XCTestCase {
    private var server: StubServer!

    override func setUp() {
        continueAfterFailure = false
    }

    override func tearDown() {
        for request in server?.requests ?? [] { print("Asked for", request.method, request.path) }
        server?.stop()
    }

    @MainActor
    func testAPhotoScrolledPastShowsAfterComingBack() throws {
        let photosAreSent = Switch()
        // Magenta and green, as nothing else in the app is.
        let first = Self.photo(.init(red: 1, green: 0, blue: 1, alpha: 1))
        let others = Self.photo(.init(red: 0, green: 1, blue: 0, alpha: 1))
        server = try StubServer { request in
            switch (request.method, request.path) {
            case ("GET", "/api/v1/feed"), ("GET", "/api/v1/activities"):
                .ok(Self.feed)
            case ("GET", Self.photoPath(0)):
                .init(png: first) { photosAreSent.isOn }
            case ("GET", _) where request.path.hasPrefix("/api/v1/photos/"):
                .init(png: others) { photosAreSent.isOn }
            default:
                StubServer.signInAnswer(request) ?? .notFound
            }
        }
        let app = try launchAndEnterServer(server.start())
        signIn(app, password: "correct horse")

        wait("the first photo to be asked for", in: app) {
            self.declineToSaveThePassword(app)
            return self.timesAsked(for: 0) > 0
        }
        let before = timesAsked(for: 0)
        scroll(app, to: Self.count - 1) { app.swipeUp() }
        // Before scrolling back: the app gives up on a photo that is kept back for 30 seconds, and a simulator may stall.
        photosAreSent.turnOn()
        scroll(app, to: 0) { app.swipeDown() }
        wait("the first photo to be asked for again, as its download was stopped", in: app) {
            self.timesAsked(for: 0) > before
        }
        wait("the first photo", in: app) { self.shows { red, green, blue in red > 180 && green < 100 && blue > 180 } }

        wait("the photos below it", in: app) {
            if self.shows({ red, green, blue in red < 150 && green > 180 && blue < 120 }) { return true }
            self.attempt { app.swipeUp() }
            return false
        }
    }

    // MARK: Steps

    @MainActor
    private func scroll(_ app: XCUIApplication, to index: Int, by swipe: () -> Void) {
        let card = activityCard(app, name: Self.name(index))
        wait("the card of \(Self.name(index))", in: app) {
            if card.exists, card.isHittable { return true }
            self.declineToSaveThePassword(app)
            self.attempt(swipe)
            return false
        }
    }

    private func timesAsked(for photo: Int) -> Int {
        server.requests.count { $0.path == Self.photoPath(photo) }
    }

    /// Whether a good part of the screen has a colour for which [matches] holds, given red, green and blue.
    @MainActor
    private func shows(_ matches: (UInt8, UInt8, UInt8) -> Bool) -> Bool {
        guard let screen = XCUIScreen.main.screenshot().image.cgImage,
              let colors = CGColorSpace(name: CGColorSpace.sRGB)
        else { return false }
        let side = 100
        var bytes = [UInt8](repeating: 0, count: side * side * 4)
        bytes.withUnsafeMutableBytes { buffer in
            CGContext(
                data: buffer.baseAddress,
                width: side,
                height: side,
                bitsPerComponent: 8,
                bytesPerRow: side * 4,
                space: colors,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )?.draw(screen, in: CGRect(x: 0, y: 0, width: side, height: side))
        }
        let matching = stride(from: 0, to: bytes.count, by: 4).count { matches(bytes[$0], bytes[$0 + 1], bytes[$0 + 2]) }
        // Part of a photo may be off the screen: 240 points high and nearly as wide as the screen, it covers a quarter.
        return matching > side * side / 50
    }

    // MARK: What the server sends

    /// Enough that many photos start to load after more than three were scrolled past.
    private static let count = 12

    /// From 10, so that no name is the beginning of another.
    private static func name(_ index: Int) -> String { "Photo run number \(index + 10)" }

    private static func photoPath(_ index: Int) -> String { "/api/v1/photos/\(index)" }

    private static let feed: String = {
        let activities = (0 ..< count).map { index in
            StubServer.activity(
                id: "photo-\(index)",
                name: name(index),
                // The app puts the newest first, whatever the server's order.
                startedAt: "2026-03-01T07:\(59 - index):00.000Z",
                #""images":[{"id":"image-\#(index)","preview":"\#(photoPath(index))"}],"#
            )
        }
        return #"{"activities":[\#(activities.joined(separator: ","))],"nextCursor":null,"total":\#(count)}"#
    }()

    @MainActor
    private static func photo(_ color: UIColor) -> Data {
        UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).pngData { context in
            color.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 40, height: 30))
        }
    }
}
