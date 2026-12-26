import XCTest

/// A lift's best efforts against a stub server: the pinned chart and the past workouts under it follow each
/// other, and older workouts are shown as the chart is dragged to them.
final class BestEffortsTests: XCTestCase {
    /// The workouts each lift has, numbered from the oldest. The app shows the newest 20 until asked for more.
    private static let workouts = 30

    private var server: StubServer!
    private var serverUrl = ""

    override func setUpWithError() throws {
        continueAfterFailure = false
        server = try StubServer { request in
            switch request.path {
            case "/api/v1/auth/capabilities":
                .ok("{}")
            case "/api/v1/auth/setup":
                .ok(#"{"setupRequired":false}"#)
            case "/api/v1/auth/login":
                .ok(#"{"accessToken":"stub-token","user":{"id":"u1","role":"user","unitSystem":"metric"}}"#)
            case "/api/v1/auth/me":
                .ok(#"{"id":"u1","email":"ada@example.com","firstName":"Ada","lastName":"L","role":"user","unitSystem":"metric"}"#)
            case "/api/v1/feed", "/api/v1/activities", "/api/v1/people/u1/activities":
                .ok(#"{"activities":[],"nextCursor":null,"total":0}"#)
            case "/api/v1/live-activities":
                .ok("[]")
            case "/api/v1/people/u1":
                .ok(Self.person)
            case "/api/v1/people/u1/activities/totals":
                .ok(#"{"months":[]}"#)
            case "/api/v1/people/u1/records":
                .ok(#"{"run5k":null,"longestRide":null,"lifts":[]}"#)
            case "/api/v1/strength/bests":
                .ok("[\(Self.bests("squat", "Squat")),\(Self.bests("bench", "Bench"))]")
            case "/api/v1/strength/exercises/squat":
                .ok(Self.lift("squat", "Squat", lightest: 71))
            case "/api/v1/strength/exercises/bench":
                .ok(Self.lift("bench", "Bench", lightest: 41))
            default:
                .notFound
            }
        }
        serverUrl = try server.start()
    }

    override func tearDown() {
        server.stop()
    }

    /// One long test, since signing in takes longer than all the rest.
    @MainActor
    func testALiftsChartAndPastWorkoutsFollowEachOther() throws {
        let app = openBestEfforts()
        tap("best-efforts-sport-strength", app.buttons)
        assertChart(app, endsWith: "100 kg")
        app.buttons["e1RM"].firstMatch.tap()
        assertChart(app, endsWith: "200 kg")
        app.buttons["best-efforts-lift-bench"].tap()
        assertChart(app, endsWith: "70 kg")

        // The newest workouts, and only the first page of them.
        let newest = Self.workouts
        let secondPage = newest - 20
        var screen = try settled(app)
        XCTAssertEqual(screen.underChart, newest, "The newest workout is not first: \(screen)")
        XCTAssertNil(screen.tops[secondPage], "More than the first page is shown: \(screen)")

        // The chart leads the list past its first page, which has to grow for that.
        for _ in 0 ..< 6 where screen.tops[secondPage] == nil {
            dragChart(app, screen, by: 0.6)
            screen = try settled(app)
        }
        XCTAssertNotNil(screen.tops[secondPage], "Dragging the chart did not show the second page: \(screen)")
        let reached = screen.underChart ?? newest
        XCTAssertLessThan(reached, newest - 8, "The list did not follow the chart: \(screen)")

        // The list leads the chart back to the newest workout.
        for _ in 0 ..< 15 where (screen.tops[newest] ?? 0) < screen.chart.maxY {
            point(app, x: screen.chart.midX, y: screen.chart.maxY + 80).press(
                forDuration: 0.05,
                thenDragTo: point(app, x: screen.chart.midX, y: screen.chart.maxY + 330),
                withVelocity: .fast,
                thenHoldForDuration: 0
            )
            screen = try settled(app)
        }
        XCTAssertEqual(screen.underChart, newest, "The list did not scroll back up: \(screen)")

        // A few workouts older. Had the chart not come along with the list, it would start from `reached`.
        dragChart(app, screen, by: 0.4, hold: 0.3)
        screen = try settled(app)
        let after = screen.underChart ?? 0
        XCTAssertTrue((newest - 8 ..< newest).contains(after), "The chart did not follow the list: \(screen)")
    }

    // MARK: - Steps

    /// Signs in and opens best efforts from the You tab.
    @MainActor
    private func openBestEfforts() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-kondis-reset", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        type(serverUrl, into: "server-url", app.textFields)
        app.buttons["check-server"].tap()
        type("ada@example.com", into: "email", app.textFields)
        type("correct horse", into: "password", app.secureTextFields)
        app.buttons["sign-in"].tap()
        tap("You", app.tabBars.buttons)
        tap("profile-records", app.buttons)
        return app
    }

    @MainActor
    private func type(_ text: String, into name: String, _ fields: XCUIElementQuery) {
        tap(name, fields)
        fields[name].typeText(text)
    }

    @MainActor
    private func tap(_ name: String, _ elements: XCUIElementQuery) {
        let shown = eventually { elements[name].exists }
        XCTAssertTrue(shown, "There is no \(name) to tap")
        elements[name].tap()
    }

    /// Drags the chart toward older workouts, by a part of its width.
    @MainActor
    private func dragChart(_ app: XCUIApplication, _ screen: Screen, by part: CGFloat, hold: TimeInterval = 0) {
        let start = screen.chart.minX + screen.chart.width * 0.3
        point(app, x: start, y: screen.chart.midY).press(
            forDuration: 0.05,
            thenDragTo: point(app, x: start + screen.chart.width * part, y: screen.chart.midY),
            withVelocity: .default,
            thenHoldForDuration: hold
        )
    }

    @MainActor
    private func point(_ app: XCUIApplication, x: CGFloat, y: CGFloat) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
    }

    // MARK: - What the screen shows

    /// The chart reads its points out from the oldest to the newest, such as "Mar 1, 2026: 100 kg".
    @MainActor
    private func assertChart(_ app: XCUIApplication, endsWith value: String) {
        let chart = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == 'best-efforts-chart' AND label ENDSWITH %@", ": \(value)")
        ).firstMatch
        let shown = eventually { chart.exists }
        XCTAssertTrue(shown, "No chart ends with \(value)")
    }

    /// Where the chart and the bench press's past workouts are, all read at the same moment.
    private struct Screen: Equatable {
        /// The top of each workout's name on the screen, by its number.
        var tops: [Int: CGFloat] = [:]
        var chart = CGRect.zero

        /// The newest workout not yet scrolled away under the chart.
        var underChart: Int? { tops.filter { $0.value >= chart.maxY }.keys.max() }

        @MainActor
        init(_ app: XCUIApplication) throws {
            let name = "Bench day "
            var elements: [any XCUIElementSnapshot] = try [app.snapshot()]
            while let element = elements.popLast() {
                if element.identifier == "best-efforts-chart", element.frame.maxY > chart.maxY { chart = element.frame }
                if element.label.hasPrefix(name), let number = Int(element.label.dropFirst(name.count)) {
                    tops[number] = element.frame.minY
                }
                elements += element.children
            }
        }
    }

    /// The screen once it has stopped moving.
    @MainActor
    private func settled(_ app: XCUIApplication) throws -> Screen {
        var last = try Screen(app)
        let still = try eventually {
            let now = try Screen(app)
            defer { last = now }
            return now == last
        }
        XCTAssertTrue(still, "The screen keeps moving")
        return last
    }

    /// Whether `condition` comes true within a while.
    @MainActor
    private func eventually(_ condition: () throws -> Bool) rethrows -> Bool {
        let deadline = Date(timeIntervalSinceNow: 20)
        while try !condition() {
            if Date() > deadline { return false }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.2))
        }
        return true
    }

    // MARK: - What the server answers

    private static let person = """
    {"user":{"id":"u1","firstName":"Ada","lastName":"L"},
    "relation":{"following":false,"incomingRequest":false,"outgoingRequest":false,"blockedByViewer":false,
    "blockedViewer":false}}
    """

    /// The start of workout `number`, one every third day.
    private static func start(_ number: Int) -> String {
        let first = 1_756_720_800.0
        return ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: first + Double(number) * 3 * 86400))
    }

    private static func exercise(_ id: String, _ name: String) -> String {
        #"{"id":"\#(id)","name":"\#(name)","equipment":"barbell","measure":"weight_reps"}"#
    }

    private static func bests(_ id: String, _ name: String) -> String {
        let best = #"{"value":100,"weightKg":100,"reps":5,"workoutId":"w1","achievedAt":"\#(start(1))"}"#
        return #"{"exercise":\#(exercise(id, name)),"e1rm":\#(best),"heaviest":\#(best),"lastTrainedAt":null}"#
    }

    /// A lift, a kilo heavier each workout from `lightest`, with estimated maxes 100 kg over that. Workout 7 of the
    /// squat is called "Squat day 7".
    private static func lift(_ id: String, _ name: String, lightest: Int) -> String {
        let numbers = (1 ... workouts).reversed()
        let sessions = numbers.map { number in
            """
            {"workoutId":"\(id)-\(number)","workoutName":"\(name) day \(number)","activityId":null,
            "startedAt":"\(start(number))","sets":[{"kind":"working","weightKg":\(lightest + number - 1),"reps":5}],"records":[]}
            """
        }
        let estimates = numbers.map { number in
            """
            {"workoutId":"\(id)-\(number)","activityId":null,"startedAt":"\(start(number))",
            "e1rm":\(lightest + number + 99),"weightKg":\(lightest + number - 1),"reps":5}
            """
        }
        return """
        {"exercise":\(exercise(id, name)),"sessions":[\(sessions.joined(separator: ","))],
        "e1rmSeries":[\(estimates.joined(separator: ","))],"heaviest":null,"bestE1rm":null,"repMaxes":[]}
        """
    }
}
