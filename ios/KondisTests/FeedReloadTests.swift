import Foundation
import KondisCore
import Testing
@testable import Kondis

/// The feed that is loaded again although nobody asked for it: what reaches the server, and what stays on the screen.
/// Down to the server's answers, everything is the app's own.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1)))
struct FeedReloadTests {
    private let server = FeedServer()
    private let store: SettingsStore
    private let app: AppModel
    private let repository: ActivityRepository

    init() throws {
        store = try SettingsStore(defaults: #require(UserDefaults(suiteName: "kondis-tests-\(UUID().uuidString)")))
        try store.setServerUrl("https://\(UUID().uuidString.lowercased()).example")
        store.setSession(token: "token-1", accountId: "u1", role: "user")
        app = AppModel(store: store, transport: server)
        repository = ActivityRepository(app: app)
    }

    /// A feed whose first [pages] pages are loaded and that counts as old, with its start on the screen.
    private func openFeed(pages: Int = 1, fresh: Duration = .zero) async throws -> FeedModel {
        let feed = FeedModel(repository: repository, app: app, age: FeedAge(fresh: fresh))
        feed.atStart = true
        feed.refreshIfOld()
        #expect(server.asked.isEmpty, "The first load is asked for by the search")
        await feed.searchChanged()
        while feed.activities.count < pages * 20 { await feed.loadMore() }
        #expect(shown(feed) == Array((101 - pages * 20 ... 100).reversed()))
        #expect(feed.error == nil)
        server.forget()
        return feed
    }

    /// The numbers of the activities on the screen, from the top.
    private func shown(_ feed: FeedModel) -> [Int] { feed.activities.compactMap { Int($0.id.dropFirst(4)) } }

    /// Lets everything under way that does not wait for the server come to its end.
    private func settle() async throws {
        for _ in 0 ..< 200 { await Task.yield() }
        try await Task.sleep(for: .milliseconds(100))
    }

    @Test func anOldFeedIsLoadedAgainOnce() async throws {
        let feed = try await openFeed()
        server.newest = 103
        server.hold()
        feed.refreshIfOld()
        feed.refreshIfOld()
        await server.waits(for: 1)
        #expect(!feed.refreshing, "Nobody asked for it, so there is no spinner")
        #expect(shown(feed).first == 100)
        server.release()
        await until { shown(feed).first == 103 }
        #expect(shown(feed) == Array((84 ... 103).reversed()))
        #expect(server.asked == ["feed"])
    }

    @Test func aNewFeedIsNotLoadedAgain() async throws {
        let feed = try await openFeed(fresh: .seconds(3600))
        feed.refreshIfOld()
        try await settle()
        #expect(server.asked.isEmpty)
    }

    @Test func aFeedThatIsScrolledDownIsLeftAlone() async throws {
        let feed = try await openFeed(pages: 3)
        server.newest = 103
        feed.atStart = false
        feed.refreshIfOld()
        try await settle()
        #expect(server.asked.isEmpty)
        #expect(shown(feed).count == 60)
    }

    @Test func aNewActivityWaitsForTheStartOfTheFeed() async throws {
        let feed = try await openFeed(pages: 3, fresh: .seconds(3600))
        server.newest = 101
        feed.atStart = false
        await feed.refreshForNewActivity()
        feed.refreshIfOld()
        try await settle()
        #expect(server.asked.isEmpty)
        #expect(shown(feed) == Array((41 ... 100).reversed()))

        // The next page is still the one after these.
        await feed.loadMore()
        #expect(shown(feed) == Array((21 ... 100).reversed()))

        feed.atStart = true
        feed.refreshIfOld()
        await until { shown(feed).first == 101 }
        server.forget()
        feed.refreshIfOld()
        try await settle()
        #expect(server.asked.isEmpty, "It is new again")
    }

    @Test func aNewActivityShowsAtOnceAtTheStartOfTheFeed() async throws {
        let feed = try await openFeed(pages: 3, fresh: .seconds(3600))
        server.newest = 101
        await feed.refreshForNewActivity()
        #expect(shown(feed) == Array((82 ... 101).reversed()))
    }

    /// Cancelling does not stop an answer that has already arrived, which [FeedServer] plays by ignoring it.
    @Test func scrollingAwayMeanwhileKeepsThePlace() async throws {
        let feed = try await openFeed(pages: 3)
        server.newest = 103
        server.hold()
        feed.refreshIfOld()
        await server.waits(for: 1)
        feed.atStart = false
        server.release()
        try await settle()
        #expect(shown(feed) == Array((41 ... 100).reversed()))

        feed.atStart = true
        feed.refreshIfOld()
        await until { shown(feed).first == 103 }
    }

    @Test(arguments: [true, false]) func theNextPageLeavesNoGap(reloadAnswersFirst: Bool) async throws {
        let feed = try await openFeed()
        server.newest = 105
        server.hold()
        feed.refreshIfOld()
        await server.waits(for: 1)
        let next = Task { await feed.loadMore() }
        await server.waits(for: 2)
        #expect(server.asked == ["feed", "feed after 81"])
        server.release(reloadAnswersFirst ? 0 : 1)
        if !reloadAnswersFirst { await next.value }
        try await settle()
        server.release()
        await next.value
        try await settle()
        #expect(shown(feed) == Array((61 ... 100).reversed()))

        // And the page after that goes on where this one ended.
        await feed.loadMore()
        #expect(shown(feed) == Array((41 ... 100).reversed()))
    }

    @Test func aReloadThatFailsChangesNothing() async throws {
        let feed = try await openFeed(pages: 2)
        server.newest = 103
        server.isDown = true
        feed.refreshIfOld()
        await server.waits(for: 1)
        try await settle()
        #expect(feed.error == nil)
        #expect(!feed.refreshing)
        #expect(shown(feed) == Array((61 ... 100).reversed()))

        server.isDown = false
        await feed.loadMore()
        #expect(shown(feed) == Array((41 ... 100).reversed()), "The next page is still the one after these")
        feed.refreshIfOld()
        await until { shown(feed).first == 103 }
    }

    @Test func aReloadClearsTheErrorOfAPull() async throws {
        let feed = try await openFeed(fresh: .seconds(3600))
        server.isDown = true
        await feed.refresh()
        #expect(feed.error != nil)
        server.isDown = false
        feed.refreshIfOld()
        await until { feed.error == nil }
        #expect(shown(feed).count == 20)
    }

    @Test func aPullMeanwhileWins() async throws {
        let feed = try await openFeed()
        server.newest = 101
        server.hold()
        feed.refreshIfOld()
        await server.waits(for: 1)
        server.newest = 102
        let pull = Task { await feed.refresh() }
        await server.waits(for: 2)
        server.release(1)
        await pull.value
        #expect(shown(feed).first == 102)
        server.release()
        try await settle()
        #expect(shown(feed).first == 102, "The older answer came last")
    }

    @Test func aSearchIsLeftAlone() async throws {
        let feed = try await openFeed()
        feed.search = "Run"
        feed.refreshIfOld()
        try await settle()
        #expect(server.asked.isEmpty)
    }

    @Test func signingOutMeanwhileIsHarmless() async throws {
        let feed = try await openFeed()
        server.newest = 103
        server.hold()
        feed.refreshIfOld()
        await server.waits(for: 1)
        store.setAccessToken(nil)
        app.reload()
        server.release()
        try await settle()
        #expect(feed.error == nil)
        #expect(!shown(feed).contains(103))
        feed.refreshIfOld()
        try await settle()
        #expect(server.asked == ["feed"], "Nothing is asked for without a session")
    }

    @Test func anotherAccountDoesNotGetTheAnswer() async throws {
        let feed = try await openFeed()
        server.newest = 103
        server.hold()
        feed.refreshIfOld()
        await server.waits(for: 1)
        store.setSession(token: "token-2", accountId: "u2", role: "user")
        app.reload()
        // The feed of the account that signs in is a new one, over the same cache.
        let other = FeedModel(repository: repository, app: app, age: FeedAge())
        await other.start()
        #expect(shown(other).isEmpty)
        server.release()
        try await settle()
        #expect(shown(other).isEmpty)
        #expect(other.error == nil)
    }

    private func until(_ condition: () -> Bool) async {
        while !condition(), !Task.isCancelled { try? await Task.sleep(for: .milliseconds(5)) }
    }
}

/// Answers for the feed: activities run-1 to run-[newest], newest first, 20 a page. It answers requests that were
/// cancelled, too.
private final nonisolated class FeedServer: HTTPTransport, @unchecked Sendable {
    private struct State {
        var newest = 100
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

    var isDown: Bool {
        get { lock.withLock { state.isDown } }
        set { lock.withLock { state.isDown = newValue } }
    }

    var asked: [String] { lock.withLock { state.asked } }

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
        guard let url = request.url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw URLError(.badURL)
        }
        let cursor = parts.queryItems?.first { $0.name == "cursor" }?.value
        let (gate, newest, isDown) = lock.withLock {
            let index = state.asked.count
            state.asked.append(url.lastPathComponent + (cursor.map { " after \($0)" } ?? ""))
            var gate: AsyncStream<Void>?
            if state.holds {
                let (stream, continuation) = AsyncStream.makeStream(of: Void.self)
                state.gates[index] = continuation
                gate = stream
            }
            return (gate, state.newest, state.isDown)
        }
        // In a task of its own, which is not cancelled with the caller.
        if let gate { await Task.detached { for await _ in gate {} }.value }
        if isDown { throw URLError(.notConnectedToInternet) }
        guard url.lastPathComponent == "feed",
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)
        else { throw URLError(.resourceUnavailable) }
        let first = cursor.flatMap(Int.init).map { $0 - 1 } ?? newest
        let numbers = (0 ..< 20).map { first - $0 }.filter { $0 > 0 }
        let next = numbers.last.flatMap { $0 > 1 ? "\"\($0)\"" : nil } ?? "null"
        let rows = numbers.map(Self.activity).joined(separator: ",")
        return (Data(#"{"activities":[\#(rows)],"nextCursor":\#(next),"total":\#(newest)}"#.utf8), response)
    }

    private static func activity(_ number: Int) -> String {
        let time = Date(timeIntervalSince1970: 1_767_225_600 + Double(number) * 3600).ISO8601Format()
        return #"{"id":"run-\#(number)","sport":"run","name":"Run \#(number)","startedAt":"\#(time)"}"#
    }
}
