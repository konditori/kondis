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
        case ("GET", "/api/v1/people/u1"):
            .ok(#"""
            {"user":{"id":"u1","firstName":"Ada","lastName":"L"},"relation":{"following":false,
            "incomingRequest":false,"outgoingRequest":false,"blockedByViewer":false,"blockedViewer":false}}
            """#)
        case ("GET", "/api/v1/people/u1/activities"):
            .ok(#"{"activities":[\#(activity())],"nextCursor":null,"total":1}"#)
        case ("GET", "/api/v1/live-activities"):
            .ok("[]")
        default:
            nil
        }
    }

    /// The feed's activity, and with [more] fields an activity as its own page gets it.
    static func activity(
        id: String = "a1",
        name: String = "Stub morning run",
        startedAt: String = "2026-03-01T07:00:00.000Z",
        _ more: String = ""
    ) -> String {
        """
        {"id":"\(id)","sport":"run","name":"\(name)","description":null,
        "excludeFromRankings":false,"startedAt":"\(startedAt)","timezoneOffsetMinutes":60,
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
//
// A simulator that has just started can stall for many seconds, most of all when the keyboard first shows: taps
// come before the text that was typed, and a field loses the keyboard again. So every step here looks at what
// the screen shows and tries again until it is right.
@MainActor
extension XCTestCase {
    func launchAndEnterServer(_ serverUrl: String, arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-kondis-reset", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + arguments
        app.launch()
        enter(serverUrl, into: "server-url", of: app.textFields, in: app)
        let check = app.buttons["check-server"]
        wait("the email field, after Continue was pressed", in: app) {
            let email = app.textFields["email"]
            if email.exists { return true }
            // Disabled while the app asks the server.
            self.attempt { if check.isEnabled { check.tap() } }
            return email.waitForExistence(timeout: 10)
        }
        return app
    }

    /// Returns once the server's answer shows: another screen, or an error.
    func signIn(_ app: XCUIApplication, password: String) {
        enter("ada@example.com", into: "email", of: app.textFields, in: app)
        enter(password, into: "password", of: app.secureTextFields, in: app)
        let button = app.buttons["sign-in"]
        let error = app.staticTexts["login-error"]
        wait("an answer to signing in", in: app) {
            if !button.exists || error.exists { return true }
            self.attempt { if button.isEnabled { button.tap() } }
            return self.comes(true: { !button.exists || error.exists }, within: 10)
        }
    }

    /// The feed's card of a stub server's activity. Its link reads as one button whose label holds the title,
    /// so match on the label.
    func activityCard(_ app: XCUIApplication, name: String = "Stub morning run") -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    }

    /// iOS may offer to save the password, on top of what the app shows.
    func declineToSaveThePassword(_ app: XCUIApplication) {
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for button in [app.buttons["Not Now"], system.buttons["Not Now"]] where button.exists {
            attempt { button.tap() }
        }
    }

    /// Looks again and again until [condition] holds, and fails saying [what] was missing and what [app] shows.
    func wait(
        _ what: String,
        in app: XCUIApplication,
        timeout: TimeInterval = 120,
        until condition: @MainActor () -> Bool
    ) {
        guard !comes(true: condition, within: timeout) else { return }
        let texts = app.staticTexts.allElementsBoundByIndex.prefix(30).map(\.label)
        XCTFail("Waited \(Int(timeout)) s in vain for \(what). The screen shows \(texts)")
    }

    /// Whether [condition] holds before [seconds] have passed.
    func comes(true condition: @MainActor () -> Bool, within seconds: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while !condition() {
            guard Date() < deadline else { return false }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return true
    }

    /// Does what may fail because the screen changes meanwhile. The wait around it looks and tries again.
    func attempt(_ action: () -> Void) {
        let halts = !continueAfterFailure
        continueAfterFailure = true
        XCTExpectFailure("The screen changed; the test tries again", strict: false) { action() }
        continueAfterFailure = !halts
    }

    /// Types [text] into the field [id], until the field holds it. A password shows as a dot a character.
    private func enter(_ text: String, into id: String, of fields: XCUIElementQuery, in app: XCUIApplication) {
        let field = fields[id]
        let dots = String(repeating: "•", count: text.count)
        func content() -> String {
            let value = field.exists ? field.value as? String ?? "" : ""
            return value == field.placeholderValue ? "" : value
        }
        wait("\(id) to hold what was typed", in: app) {
            guard field.exists else { return false }
            if [text, dots].contains(content()) { return true }
            // At the end of the field, where the keyboard's delete takes away what an earlier try left.
            self.attempt { field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap() }
            let left = String(repeating: XCUIKeyboardKey.delete.rawValue, count: content().count)
            // Fails when the field did not get the keyboard, or lost it.
            self.attempt { field.typeText(left + text) }
            // The text can come after typeText returns, a character at a time.
            return self.comes(true: { [text, dots].contains(content()) }, within: 15)
        }
    }
}
