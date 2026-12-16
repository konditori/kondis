import XCTest

/// Signs in against a stub server and checks the feed shows the server's activity, end to end through the
/// real app: the address check, the credentials form, the session and the first feed page.
final class SignInTests: XCTestCase {
    private var server: StubServer!
    private var serverUrl = ""

    override func setUpWithError() throws {
        continueAfterFailure = false
        server = try StubServer { request in
            switch (request.method, request.path) {
            case ("GET", "/api/v1/auth/capabilities"):
                .ok("{}")
            case ("GET", "/api/v1/auth/setup"):
                .ok(#"{"setupRequired":false}"#)
            case ("POST", "/api/v1/auth/login"):
                if request.body.contains("correct horse") {
                    .ok(#"{"accessToken":"stub-token","user":{"id":"u1","role":"user","unitSystem":"metric"}}"#)
                } else {
                    StubServer.Response(status: 401, json: #"{"message":"Invalid email or password","statusCode":401}"#)
                }
            case ("GET", "/api/v1/auth/me"):
                .ok(#"{"id":"u1","email":"ada@example.com","firstName":"Ada","lastName":"L","role":"user","unitSystem":"metric"}"#)
            case ("GET", "/api/v1/feed"), ("GET", "/api/v1/activities"):
                .ok(Self.feedPage)
            case ("GET", "/api/v1/live-activities"):
                .ok("[]")
            default:
                .notFound
            }
        }
        serverUrl = try server.start()
    }

    override func tearDown() {
        server.stop()
    }

    private static let feedPage = """
    {"activities":[{"id":"a1","sport":"run","name":"Stub morning run","description":null,
    "excludeFromRankings":false,"startedAt":"2026-03-01T07:00:00.000Z","timezoneOffsetMinutes":60,
    "metrics":{"elapsedTime":1800,"movingTime":1790,"distance":5012,"elevationGain":12,"elevationLoss":11,
    "avgSpeed":2.8,"maxSpeed":3.9,"avgHr":null,"maxHr":null,"avgCadence":null,"maxCadence":null,"avgPower":null,
    "maxPower":null,"normalizedPower":null,"calories":null},"createdAt":"2026-03-01T08:00:00.000Z",
    "updatedAt":"2026-03-01T08:00:00.000Z","userId":"u1",
    "athlete":{"id":"u1","firstName":"Ada","lastName":"L"},"likeCount":2,"commentCount":0,"viewerLiked":false}],
    "nextCursor":null,"total":1}
    """

    // XCUIApplication and XCUIElement are main-actor isolated; values are read into locals before they go to
    // an XCTAssert, whose autoclosures are not.
    @MainActor
    private func launchAndEnterServer() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-kondis-reset", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let field = app.textFields["server-url"]
        let fieldShown = field.waitForExistence(timeout: 20)
        XCTAssertTrue(fieldShown)
        field.tap()
        field.typeText(serverUrl)
        app.buttons["check-server"].tap()
        let emailShown = app.textFields["email"].waitForExistence(timeout: 20)
        XCTAssertTrue(emailShown)
        return app
    }

    @MainActor
    private func signIn(_ app: XCUIApplication, password: String) {
        let email = app.textFields["email"]
        email.tap()
        email.typeText("ada@example.com")
        let field = app.secureTextFields["password"]
        field.tap()
        field.typeText(password)
        app.buttons["sign-in"].tap()
    }

    @MainActor
    func testSigningInShowsTheFeed() {
        let app = launchAndEnterServer()
        signIn(app, password: "correct horse")
        // The card's link reads as one button whose label holds the title.
        let card = app.descendants(matching: .any).matching(identifier: "activity-card-open-a1").firstMatch
        let feedShown = card.waitForExistence(timeout: 20)
        XCTAssertTrue(feedShown)
        let label = card.label
        XCTAssertTrue(label.contains("Stub morning run"), label)
        XCTAssertTrue(server.requests.contains { $0.path == "/api/v1/feed" })
        // No credentials reach the server before the address check is done.
        XCTAssertEqual(server.requests.first?.path, "/api/v1/auth/capabilities")
    }

    @MainActor
    func testAWrongPasswordShowsTheServersReason() {
        let app = launchAndEnterServer()
        signIn(app, password: "wrong")
        let error = app.staticTexts["login-error"]
        let errorShown = error.waitForExistence(timeout: 20)
        XCTAssertTrue(errorShown)
        let label = error.label
        XCTAssertTrue(label.contains("Invalid email or password"), label)
    }
}
