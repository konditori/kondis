import XCTest

extension StubServer {
    /// What a server answers the app while Ada signs in with "correct horse" and her feed shows, or nil for any
    /// other request.
    static func signInAnswer(_ request: Request) -> Response? {
        switch (request.method, request.path) {
        case ("GET", "/api/v1/auth/capabilities"):
            .ok("{}")
        case ("GET", "/api/v1/auth/setup"):
            .ok(#"{"setupRequired":false}"#)
        case ("POST", "/api/v1/auth/login"):
            if request.body.contains("correct horse") {
                .ok(#"{"accessToken":"stub-token","user":{"id":"u1","role":"user","unitSystem":"metric"}}"#)
            } else {
                Response(status: 401, json: #"{"message":"Invalid email or password","statusCode":401}"#)
            }
        case ("GET", "/api/v1/auth/me"):
            .ok(#"{"id":"u1","email":"ada@example.com","firstName":"Ada","lastName":"L","role":"user","unitSystem":"metric"}"#)
        case ("GET", "/api/v1/feed"), ("GET", "/api/v1/activities"):
            .ok(#"{"activities":[\#(activity())],"nextCursor":null,"total":1}"#)
        case ("GET", "/api/v1/live-activities"):
            .ok("[]")
        default:
            nil
        }
    }

    /// The feed's activity, and with [more] fields the same activity as its own page gets it.
    static func activity(_ more: String = "") -> String {
        """
        {"id":"a1","sport":"run","name":"Stub morning run","description":null,
        "excludeFromRankings":false,"startedAt":"2026-03-01T07:00:00.000Z","timezoneOffsetMinutes":60,
        "metrics":{"elapsedTime":1800,"movingTime":1790,"distance":5012,"elevationGain":12,"elevationLoss":11,
        "avgSpeed":2.8,"maxSpeed":3.9,"avgHr":null,"maxHr":null,"avgCadence":null,"maxCadence":null,"avgPower":null,
        "maxPower":null,"normalizedPower":null,"calories":null},"createdAt":"2026-03-01T08:00:00.000Z",
        "updatedAt":"2026-03-01T08:00:00.000Z","userId":"u1",\(more)
        "athlete":{"id":"u1","firstName":"Ada","lastName":"L"},"likeCount":2,"commentCount":0,"viewerLiked":false}
        """
    }
}

// XCUIApplication and XCUIElement are main-actor isolated; values are read into locals before they go to
// an XCTAssert, whose autoclosures are not.
@MainActor
extension XCTestCase {
    func launchAndEnterServer(_ serverUrl: String) -> XCUIApplication {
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

    func signIn(_ app: XCUIApplication, password: String) {
        let email = app.textFields["email"]
        email.tap()
        email.typeText("ada@example.com")
        let field = app.secureTextFields["password"]
        field.tap()
        field.typeText(password)
        app.buttons["sign-in"].tap()
    }

    /// The feed's card of the stub server's activity. Its link reads as one button whose label holds the title,
    /// so match on the label.
    func activityCard(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "Stub morning run")).firstMatch
    }
}
