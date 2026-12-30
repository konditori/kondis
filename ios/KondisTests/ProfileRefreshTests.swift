import Foundation
import KondisCore
import Testing
@testable import Kondis

/// The You tab on later visits and when the app comes back to it: what reaches the server, and what stays on the
/// screen. Its model lives on in between, as in the app.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1)))
struct ProfileRefreshTests {
    private let server = ProfileServer()
    private let store: SettingsStore
    private let app: AppModel

    init() throws {
        store = try SettingsStore(defaults: #require(UserDefaults(suiteName: "kondis-tests-\(UUID().uuidString)")))
        try store.setServerUrl("https://\(UUID().uuidString.lowercased()).example")
        store.setSession(token: "token-1", accountId: "u1", role: "user")
        app = AppModel(store: store, transport: server)
    }

    /// The You tab with its first [pages] pages loaded, on the screen and scrolled to the start.
    private func openPage(pages: Int = 1, fresh: Duration = .zero) async -> ProfileModel {
        let page = ProfileModel(age: FeedAge(fresh: fresh))
        page.onScreen = true
        await page.load(app: app, id: nil)
        for _ in 1 ..< pages { await page.loadMore(app: app) }
        #expect(shown(page) == Array((301 - pages * 50 ... 300).reversed()))
        #expect(page.loadErrorReason == nil)
        server.forget()
        return page
    }

    /// The numbers of the activities on the screen, from the top.
    private func shown(_ page: ProfileModel) -> [Int] {
        #expect(page.months.flatMap(\.activities) == page.activities)
        return page.activities.compactMap { Int($0.id.dropFirst(4)) }
    }

    /// Lets everything under way that does not wait for the server come to its end.
    private func settle() async throws {
        for _ in 0 ..< 200 { await Task.yield() }
        try await Task.sleep(for: .milliseconds(100))
    }

    @Test func aVisitShowsWhatIsNewAndKeepsWhatWasLoaded() async {
        let page = await openPage(pages: 3)
        server.newest = 302
        server.deleted = [290, 200]
        server.renamed = [299]
        server.hold()
        let visit = Task { await page.load(app: app, id: nil) }
        await server.waits(for: 1)
        #expect(shown(page).count == 150, "The log stays while it loads")
        #expect(!page.loading)
        server.release()
        await visit.value
        #expect(shown(page) == (151 ... 302).filter { ![290, 200].contains($0) }.reversed())
        #expect(page.activities[3].name == "Renamed")
        #expect(server.pages == ["start", "after 252", "after 202"], "As far as the deleted one that a month's count tells of")

        server.forget()
        await page.loadMore(app: app)
        #expect(server.pages == ["after 151"], "The next page is still the one after these")
        #expect(shown(page).last == 101)
    }

    @Test func aVisitWithoutChangesAsksForOnePage() async {
        let page = await openPage(pages: 4)
        await page.load(app: app, id: nil)
        #expect(server.pages == ["start"])
        #expect(server.asked.count == 4, "The person, the page, the records and the totals")
        #expect(shown(page).count == 200)
    }

    @Test func manyNewOnesLeaveNoGap() async {
        let page = await openPage(pages: 2)
        server.newest = 420
        await page.load(app: app, id: nil)
        #expect(shown(page) == Array((201 ... 420).reversed()))

        server.newest = 2000
        await page.load(app: app, id: nil)
        #expect(shown(page) == Array((1501 ... 2000).reversed()), "Too many: the log starts over")
    }

    @Test func aVisitAReturnAndAPullShareOneRefresh() async {
        let page = await openPage()
        server.newest = 301
        server.hold()
        let visit = Task { await page.load(app: app, id: nil) }
        await server.waits(for: 1)
        let back = Task { await page.refreshIfOld(app: app) }
        let pull = Task { await page.refresh(app: app) }
        await back.value
        server.release()
        await visit.value
        await pull.value
        #expect(server.pages == ["start"])
        #expect(server.asked.count == 4)
        #expect(shown(page).first == 301)
    }

    @Test func comingBackToTheAppRefreshesOnlyAnOldPageOnTheScreen() async {
        let old = await openPage()
        old.onScreen = false
        await old.refreshIfOld(app: app)
        #expect(server.asked.isEmpty)
        old.onScreen = true
        await old.refreshIfOld(app: app)
        #expect(server.pages == ["start"])

        server.forget()
        let new = await openPage(fresh: .seconds(3600))
        await new.refreshIfOld(app: app)
        #expect(server.asked.isEmpty)
    }

    @Test func furtherDownNewOnesWaitForTheStart() async {
        let page = await openPage(pages: 2)
        page.atStart = false
        server.newest = 302
        server.deleted = [295]
        await page.load(app: app, id: nil)
        #expect(shown(page) == (201 ... 300).filter { $0 != 295 }.reversed(), "The deleted one goes at once")
        await page.loadMore(app: app)
        page.atStart = true
        #expect(shown(page) == (151 ... 302).filter { $0 != 295 }.reversed())
    }

    @Test func offlineTheLogStaysWithoutAnError() async {
        let page = await openPage(pages: 2)
        server.isDown = true
        await page.load(app: app, id: nil)
        #expect(shown(page).count == 100)
        #expect(page.loadErrorReason == nil)
        #expect(page.records != nil)
        #expect(!page.totals.isEmpty)
        #expect(!page.loading)

        await page.refresh(app: app)
        #expect(page.loadErrorReason != nil, "Somebody pulled")
        #expect(shown(page).count == 100)

        server.isDown = false
        await page.load(app: app, id: nil)
        #expect(page.loadErrorReason == nil)
    }

    @Test func yourOwnLogDoesNotWaitForTheRest() async throws {
        server.hold()
        let page = ProfileModel()
        let visit = Task { await page.load(app: app, id: nil) }
        await server.waits(for: 4)
        let log = try #require(server.asked.firstIndex(of: "u1/activities")) as Int
        server.release(log)
        while page.activities.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        #expect(page.loading)
        server.release()
        await visit.value
        #expect(!page.loading)
        #expect(page.records != nil)
    }

    @Test func aFirstLoadThatFailedIsTriedAgain() async {
        server.isDown = true
        let page = ProfileModel()
        await page.load(app: app, id: nil)
        #expect(page.loadErrorReason != nil)
        #expect(!page.loading)
        server.isDown = false
        await page.load(app: app, id: nil)
        #expect(page.loadErrorReason == nil)
        #expect(shown(page).count == 50)
    }

    @Test func aPullStartsTheLogOver() async {
        let page = await openPage(pages: 3)
        await page.refresh(app: app)
        #expect(shown(page) == Array((251 ... 300).reversed()))
    }

    @Test func aPageOfTheOldLogIsNotAddedToANewOne() async throws {
        let page = await openPage(pages: 2)
        server.hold()
        let more = Task { await page.loadMore(app: app) }
        await server.waits(for: 1)
        let pull = Task { await page.refresh(app: app) }
        await server.waits(for: 2)
        while server.asked.count < 5 {
            for index in 1 ..< server.asked.count { server.release(index) }
            try await Task.sleep(for: .milliseconds(5))
        }
        for index in 1 ..< 5 { server.release(index) }
        await pull.value
        #expect(shown(page).count == 50)
        server.release()
        await more.value
        #expect(shown(page) == Array((251 ... 300).reversed()))
        #expect(!page.loadingMore)
    }

    @Test(arguments: [true, false]) func anotherAccountNeverSeesTheLog(whileLoading: Bool) async {
        let page = await openPage()
        if whileLoading { server.hold() }
        let visit = Task { await page.load(app: app, id: nil) }
        if whileLoading { await server.waits(for: 1) } else { await visit.value }
        store.setSession(token: "token-2", accountId: "u2", role: "user")
        app.reload()
        server.isDown = true
        server.release()
        await visit.value
        await page.load(app: app, id: nil)
        #expect(page.person == nil)
        #expect(shown(page).isEmpty)
        #expect(page.records == nil)
        #expect(page.totals.isEmpty)

        server.isDown = false
        await page.load(app: app, id: nil)
        #expect(page.person?.user.id == "u2")
        #expect(server.asked.last?.contains("u2") == true)
    }
}

/// Answers for a person's page: activities run-1 to run-[newest], one a day, newest first. It answers requests that
/// were cancelled, too.
private final nonisolated class ProfileServer: HTTPTransport, @unchecked Sendable {
    private struct State {
        var newest = 300
        var deleted: Set<Int> = []
        var renamed: Set<Int> = []
        var isDown = false
        var holds = false
        var asked: [String] = []
        /// Lets a held answer go, by the order of asking.
        var gates: [Int: AsyncStream<Void>.Continuation] = [:]
    }

    private let lock = NSLock()
    private var state = State()

    var newest: Int {
        get { lock.withLock { state.newest } }
        set { lock.withLock { state.newest = newValue } }
    }

    var deleted: Set<Int> {
        get { lock.withLock { state.deleted } }
        set { lock.withLock { state.deleted = newValue } }
    }

    var renamed: Set<Int> {
        get { lock.withLock { state.renamed } }
        set { lock.withLock { state.renamed = newValue } }
    }

    var isDown: Bool {
        get { lock.withLock { state.isDown } }
        set { lock.withLock { state.isDown = newValue } }
    }

    /// The paths asked for, below `people/`, and the cursor.
    var asked: [String] { lock.withLock { state.asked } }

    /// The pages of the log that were asked for.
    var pages: [String] {
        asked.filter { $0.contains("activities") && !$0.contains("totals") }.map { path in
            path.split(separator: " ", maxSplits: 1).dropFirst().first.map(String.init) ?? "start"
        }
    }

    func forget() { lock.withLock { state.asked = [] } }

    /// Keeps the answers from now on, until they are released.
    func hold() { lock.withLock { state.holds = true } }

    /// Lets one answer go, or with nil all of them and the ones to come.
    func release(_ index: Int? = nil) {
        let gates = lock.withLock {
            if index == nil { state.holds = false }
            let going = state.gates.filter { index == nil || $0.key == index }
            for key in going.keys { state.gates[key] = nil }
            return going.values
        }
        for gate in gates { gate.finish() }
    }

    /// Returns once the server was asked [count] times.
    func waits(for count: Int) async {
        while asked.count < count, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(5)) }
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let people = url.path.range(of: "/people/")
        else { throw URLError(.badURL) }
        let path = String(url.path[people.upperBound...])
        let cursor = parts.queryItems?.first { $0.name == "cursor" }?.value
        let limit = parts.queryItems?.first { $0.name == "limit" }?.value ?? ""
        let (gate, answers) = lock.withLock {
            let index = state.asked.count
            state.asked.append(path + (cursor.map { " after \($0)" } ?? ""))
            var gate: AsyncStream<Void>?
            if state.holds {
                let (stream, continuation) = AsyncStream.makeStream(of: Void.self)
                state.gates[index] = continuation
                gate = stream
            }
            return (gate, state)
        }
        // In a task of its own, which is not cancelled with the caller.
        if let gate { await Task.detached { for await _ in gate {} }.value }
        // Down counts when the answer is due.
        if isDown { throw URLError(.notConnectedToInternet) }
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil) else {
            throw URLError(.resourceUnavailable)
        }
        let body = switch path.split(separator: "/", maxSplits: 1).last {
        case "activities": Self.page(answers, after: cursor.flatMap(Int.init), limit: Int(limit) ?? 0)
        case "activities/totals": Self.totals(answers)
        case "records": #"{"run5k":null,"longestRide":null,"lifts":[]}"#
        default: #"{"user":{"id":"\#(path)","firstName":"Ada","lastName":"L"},"relation":\#(Self.relation)}"#
        }
        return (Data(body.utf8), response)
    }

    private static let relation = #"""
    {"following":false,"incomingRequest":false,"outgoingRequest":false,"blockedByViewer":false,"blockedViewer":false}
    """#

    private static func page(_ state: State, after cursor: Int?, limit: Int) -> String {
        let rest = (1 ..< (cursor ?? state.newest + 1)).reversed().filter { !state.deleted.contains($0) }
        let numbers = rest.prefix(limit)
        let next = rest.count > limit ? numbers.last.map { "\"\($0)\"" } ?? "null" : "null"
        let rows = numbers.map { number in
            let name = state.renamed.contains(number) ? "Renamed" : "Run \(number)"
            return #"{"id":"run-\#(number)","sport":"run","name":"\#(name)","startedAt":"\#(start(number))","timezoneOffsetMinutes":0}"#
        }
        return #"{"activities":[\#(rows.joined(separator: ","))],"nextCursor":\#(next),"total":\#(rest.count)}"#
    }

    private static func totals(_ state: State) -> String {
        let numbers = (1 ... state.newest).filter { !state.deleted.contains($0) }
        let months = Dictionary(grouping: numbers) { start($0).prefix(7) }.map { month, numbers in
            #"{"month":"\#(month)","sport":"run","count":\#(numbers.count),"distance":0,"movingTime":0,"volumeKg":0}"#
        }
        return #"{"months":[\#(months.joined(separator: ","))]}"#
    }

    private static func start(_ number: Int) -> String {
        Date(timeIntervalSince1970: 1_767_225_600 + Double(number) * 86400).ISO8601Format()
    }
}
