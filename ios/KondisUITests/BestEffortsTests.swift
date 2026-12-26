import XCTest

/// Best efforts against a stub server with a long history: the pinned chart and the list under it follow each
/// other, older workouts are shown as the chart is dragged to them, and both always show what was last picked.
final class BestEffortsTests: XCTestCase {
    /// The workouts each lift has, numbered from the oldest. The app shows the newest 20 until asked for more.
    private static let workouts = 60

    private var server: StubServer!
    private var serverUrl = ""
    private let trainedSince = Flag()

    override func setUpWithError() throws {
        continueAfterFailure = false
        let trainedSince = trainedSince
        server = try StubServer { request in
            guard request.path.hasPrefix("/api/v1/") else { return .notFound }
            let workouts = trainedSince.isSet ? Self.workouts + 1 : Self.workouts
            switch request.path.dropFirst("/api/v1/".count) {
            case "auth/capabilities":
                return .ok("{}")
            case "auth/setup":
                return .ok(#"{"setupRequired":false}"#)
            case "auth/login":
                return .ok(#"{"accessToken":"stub-token","user":{"id":"u1","role":"user","unitSystem":"metric"}}"#)
            case "auth/me":
                return .ok(
                    #"{"id":"u1","email":"ada@example.com","firstName":"Ada","lastName":"L","role":"user","unitSystem":"metric"}"#
                )
            case "feed", "activities", "people/u1/activities":
                return .ok(#"{"activities":[],"nextCursor":null,"total":0}"#)
            case "live-activities":
                return .ok("[]")
            case "people/u1":
                return .ok(Self.person)
            case "people/u1/activities/totals":
                return .ok(#"{"months":[]}"#)
            case "people/u1/records":
                return .ok(#"{"run5k":null,"longestRide":null,"lifts":[]}"#)
            case "activities/best-efforts/run/5k":
                return .ok(Self.runs(type: "5k", seconds: 1500))
            case "activities/best-efforts/run/10k":
                return .ok(Self.runs(type: "10k", seconds: 3000))
            case "strength/bests":
                return .ok("[\(Self.bests("squat", "Squat")),\(Self.bests("bench", "Bench"))]")
            case "strength/exercises/squat":
                return .ok(Self.lift("squat", "Squat", lightest: 41, workouts: workouts))
            case "strength/exercises/bench":
                return .ok(Self.lift("bench", "Bench", lightest: 11, workouts: workouts))
            default:
                return .notFound
            }
        }
        serverUrl = try server.start()
    }

    override func tearDown() {
        server.stop()
    }

    @MainActor
    func testTheChartAndThePastWorkoutsFollowEachOther() throws {
        let app = openBestEfforts()
        app.buttons["best-efforts-sport-strength"].tap()
        assertChart(app, endsWith: "100 kg")
        // The newest workouts, and only the first page of them.
        let opened = try Screen(app, lift: "Squat")
        XCTAssertEqual(opened.underChart, Self.workouts)
        XCTAssertNil(opened.tops[Self.workouts - 20])

        // The chart leads the list past its first page, which has to grow for that.
        try dragChart(app, toWorkout: 30, of: "Squat")

        // The list leads the chart back to the newest workout.
        var screen = try settled(app, lift: "Squat")
        for _ in 0 ..< 40 where (screen.tops[Self.workouts] ?? 0) < screen.chartBottom {
            point(app, 0.5, 0.6).press(forDuration: 0.05, thenDragTo: point(app, 0.5, 0.85))
            screen = try settled(app, lift: "Squat")
        }
        XCTAssertEqual(screen.underChart, Self.workouts)

        // About five workouts older. Had the chart not come along it would start from 30 or below.
        chartPoint(app, 0.3).press(
            forDuration: 0.05,
            thenDragTo: chartPoint(app, 0.8),
            withVelocity: .slow,
            thenHoldForDuration: 0.3
        )
        let after = try settled(app, lift: "Squat").underChart ?? 0
        XCTAssertTrue((45 ..< Self.workouts).contains(after), "Workout \(after) is under the chart")
    }

    @MainActor
    func testAnotherEffortMeasureOrLiftReplacesTheChartAndTheList() throws {
        let app = openBestEfforts()
        assertChart(app, endsWith: "25:00")
        app.buttons["best-efforts-option-10k"].tap()
        assertChart(app, endsWith: "50:00")

        app.buttons["best-efforts-sport-strength"].tap()
        assertChart(app, endsWith: "100 kg")
        app.buttons["e1RM"].firstMatch.tap()
        assertChart(app, endsWith: "200 kg")
        app.buttons["best-efforts-lift-bench"].tap()
        assertChart(app, endsWith: "70 kg")

        // A workout done since shows once the page is pulled down.
        trainedSince.set()
        let refreshed = eventually {
            if chart(app).label.hasSuffix("71 kg") { return true }
            point(app, 0.5, 0.6).press(
                forDuration: 0.05, thenDragTo: point(app, 0.5, 0.95), withVelocity: .default, thenHoldForDuration: 0.3
            )
            return false
        }
        XCTAssertTrue(refreshed)
        let newest = try settled(app, lift: "Bench").underChart
        XCTAssertEqual(newest, Self.workouts + 1)

        // Dragging pages through the lift now shown, not the one before it.
        try dragChart(app, toWorkout: 30, of: "Bench")
    }

    // MARK: - Steps

    /// Signs in and opens best efforts from the You tab.
    @MainActor
    private func openBestEfforts() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-kondis-reset", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        type(serverUrl, into: app.textFields["server-url"])
        app.buttons["check-server"].tap()
        type("ada@example.com", into: app.textFields["email"])
        type("correct horse", into: app.secureTextFields["password"])
        app.buttons["sign-in"].tap()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let tab = app.tabBars.buttons["You"]
        let records = app.buttons["profile-records"]
        let opened = eventually {
            // The system may offer to save the password.
            for dialog in [app.buttons["Not Now"], springboard.buttons["Not Now"]] where dialog.exists {
                dialog.tap()
            }
            if records.exists { return true }
            if tab.exists, !tab.isSelected { tab.tap() }
            return false
        }
        XCTAssertTrue(opened)
        records.tap()
        return app
    }

    @MainActor
    private func type(_ text: String, into field: XCUIElement) {
        let shown = field.waitForExistence(timeout: 20)
        XCTAssertTrue(shown)
        field.tap()
        field.typeText(text)
    }

    /// Drags the chart toward older workouts until `number` or an older one is under it.
    @MainActor
    private func dragChart(_ app: XCUIApplication, toWorkout number: Int, of lift: String) throws {
        var under = Int.max
        for _ in 0 ..< 25 where under > number {
            chartPoint(app, 0.3).press(forDuration: 0.05, thenDragTo: chartPoint(app, 0.9))
            under = try settled(app, lift: lift).underChart ?? .max
        }
        XCTAssertLessThanOrEqual(under, number)
    }

    // MARK: - What the screen shows

    /// The chart reads its points out from the oldest to the newest, such as "Mar 1, 2026: 100 kg".
    @MainActor
    private func assertChart(_ app: XCUIApplication, endsWith value: String) {
        let shown = eventually { chart(app).exists && chart(app).label.hasSuffix(": \(value)") }
        XCTAssertTrue(shown, "The chart does not end with \(value)")
    }

    @MainActor
    private func chart(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "best-efforts-chart").firstMatch
    }

    /// A point halfway down the chart, `x` of its width in.
    @MainActor
    private func chartPoint(_ app: XCUIApplication, _ x: CGFloat) -> XCUICoordinate {
        chart(app).coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5))
    }

    /// A point of the window, given as fractions of it.
    @MainActor
    private func point(_ app: XCUIApplication, _ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
    }

    /// Where a lift's past workouts are, all read at the same moment.
    private struct Screen: Equatable {
        /// The top of each workout's name on the screen, by its number.
        var tops: [Int: CGFloat] = [:]
        var chartBottom: CGFloat = 0

        /// The newest workout not yet scrolled away under the chart.
        var underChart: Int? { tops.filter { $0.value >= chartBottom }.keys.max() }

        @MainActor
        init(_ app: XCUIApplication, lift: String) throws {
            var elements: [any XCUIElementSnapshot] = try [app.snapshot()]
            while let element = elements.popLast() {
                if element.identifier == "best-efforts-chart" { chartBottom = max(chartBottom, element.frame.maxY) }
                if element.label.hasPrefix("\(lift) day "), let number = Int(element.label.dropFirst(lift.count + 5)) {
                    tops[number] = element.frame.minY
                }
                elements += element.children
            }
        }
    }

    /// The screen once it has stopped moving.
    @MainActor
    private func settled(_ app: XCUIApplication, lift: String) throws -> Screen {
        var last = try Screen(app, lift: lift)
        let still = try eventually {
            let now = try Screen(app, lift: lift)
            defer { last = now }
            return now == last
        }
        XCTAssertTrue(still)
        return last
    }

    /// Whether `condition` comes true within a while.
    @MainActor
    private func eventually(_ condition: () throws -> Bool) rethrows -> Bool {
        let deadline = Date(timeIntervalSinceNow: 30)
        while try !condition() {
            if Date() > deadline { return false }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.2))
        }
        return true
    }

    // MARK: - What the server answers

    /// Set by a test, read by the server on its own queue.
    private final class Flag: @unchecked Sendable {
        private let lock = NSLock()
        private var value = false

        var isSet: Bool { lock.withLock { value } }
        func set() { lock.withLock { value = true } }
    }

    private static let person = """
    {"user":{"id":"u1","firstName":"Ada","lastName":"L"},
    "relation":{"following":false,"incomingRequest":false,"outgoingRequest":false,"blockedByViewer":false,
    "blockedViewer":false}}
    """

    /// The start of workout or run `number`, one every third day.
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

    /// A lift trained `workouts` times, a kilo heavier each time from `lightest`, with estimated maxes 100 kg over
    /// that. Workout 7 of the squat is called "Squat day 7".
    private static func lift(_ id: String, _ name: String, lightest: Int, workouts: Int) -> String {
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

    /// Thirty runs, the last of them in `seconds` and the fastest.
    private static func runs(type: String, seconds: Int) -> String {
        let efforts = (1 ... 30).map { number in
            let startedAt = start(number)
            let rank = 31 - number
            return """
            {"activityId":"\(type)-\(number)","activityName":"Run \(number)","sport":"run","startedAt":"\(startedAt)",
            "elapsedTime":\(seconds + rank - 1),"value":\(seconds + rank - 1),"overallRank":\(rank),
            "year":\(startedAt.prefix(4)),"yearRank":\(rank)}
            """
        }
        return """
        {"sport":"run","type":"\(type)","valueKind":"duration","higherIsBetter":false,"distance":5000,"duration":null,
        "options":[{"type":"5k","valueKind":"duration"},{"type":"10k","valueKind":"duration"}],
        "efforts":[\(efforts.joined(separator: ","))]}
        """
    }
}
