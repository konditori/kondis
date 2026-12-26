import XCTest

/// Signs in against a stub server and checks the feed shows the server's activity, end to end through the
/// real app: the address check, the credentials form, the session, the first feed page and the You tab.
final class SignInTests: XCTestCase {
    private var server: StubServer!
    private var serverUrl = ""

    override func setUpWithError() throws {
        continueAfterFailure = false
        server = try StubServer { StubServer.signInAnswer($0) ?? .notFound }
        serverUrl = try server.start()
    }

    override func tearDown() {
        server.stop()
    }

    @MainActor
    func testSigningInShowsTheFeedAndYourLog() {
        let app = launchAndEnterServer(serverUrl)
        signIn(app, password: "correct horse")
        let feedShown = activityCard(app).waitForExistence(timeout: 60)
        XCTAssertTrue(feedShown, "The feed did not show the activity")
        XCTAssertTrue(server.requests.contains { $0.path == "/api/v1/feed" })
        // No credentials reach the server before the address check is done.
        XCTAssertEqual(server.requests.first?.path, "/api/v1/auth/capabilities")

        // The You tab shows the log although this server answers neither the records nor the totals.
        let row = app.descendants(matching: .any).matching(identifier: "profile-log-a1").firstMatch
        wait("the log on the You tab", in: app) {
            if row.exists { return true }
            self.declineToSaveThePassword(app)
            self.attempt { app.tabBars.buttons["You"].tap() }
            return row.waitForExistence(timeout: 10)
        }
        let nameShown = app.staticTexts["Ada L"].exists
        XCTAssertTrue(nameShown, "The You tab did not say whose it is")
    }

    @MainActor
    func testAWrongPasswordShowsTheServersReason() {
        let app = launchAndEnterServer(serverUrl)
        signIn(app, password: "wrong")
        let error = app.staticTexts["login-error"]
        let errorShown = error.waitForExistence(timeout: 60)
        XCTAssertTrue(errorShown, "No error showed after a wrong password")
        let label = error.label
        XCTAssertTrue(label.contains("Invalid email or password"), label)
    }
}
