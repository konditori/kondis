import Foundation
import Testing
@testable import KondisCore

@MainActor
struct SharedLoadsTests {
    /// Loads that end when the test says so, or when they are stopped.
    @MainActor
    private final class Source {
        let shared = SharedLoads<String>()
        var started: [String] = []
        var stopped: [String] = []
        var finished: [String: String] = [:]
        /// Loads that go on to their end when they are stopped, as while an image is decoded.
        var unstoppable: Set<String> = []

        /// A view that shows [key].
        func view(_ key: String) -> Task<String?, Never> {
            Task {
                await shared.value(for: key) { [self] in
                    started.append(key)
                    while !Task.isCancelled || unstoppable.contains(key) {
                        if let value = finished[key] { return value }
                        try? await Task.sleep(for: .milliseconds(1))
                    }
                    stopped.append(key)
                    return nil
                }
            }
        }

        /// Shows [key] and returns once [count] views wait for it.
        func show(_ key: String, waiting count: Int = 1) async throws -> Task<String?, Never> {
            let view = view(key)
            try await until { started.contains(key) && shared.loads[key]?.waiting == count }
            return view
        }

        /// The view goes away, leaving [count] waiting for [key].
        func hide(_ view: Task<String?, Never>, _ key: String, waiting count: Int = 0) async throws {
            view.cancel()
            try await until { shared.loads[key]?.waiting == count }
        }

        /// Scrolls past [keys], one after another.
        func pass(_ keys: String...) async throws {
            for key in keys { try await hide(show(key), key) }
        }

        func until(_ condition: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(20)
            while !condition() {
                try #require(ContinuousClock.now < deadline)
                try await Task.sleep(for: .milliseconds(1))
            }
        }
    }

    private let source = Source()

    @Test func viewsAskingAtTheSameTimeShareOneLoad() async throws {
        let first = try await source.show("a")
        let second = try await source.show("a", waiting: 2)
        source.finished["a"] = "photo"
        #expect(await first.value == "photo")
        #expect(await second.value == "photo")
        #expect(source.started == ["a"])
        #expect(source.shared.loads.isEmpty)
    }

    @Test func onlyTheLastThreeLoadsThatWereLeftGoOnWhenAnotherStarts() async throws {
        try await source.pass("a", "b", "c", "d")
        // Three were left when the last of them started.
        #expect(source.stopped.isEmpty)
        let shown = try await source.show("shown")
        try await source.until { source.stopped == ["a"] }
        #expect(Set(source.shared.loads.keys) == ["b", "c", "d", "shown"])
        source.finished = ["b": "b", "c": "c", "d": "d", "shown": "photo"]
        #expect(await shown.value == "photo")
        try await source.until { source.shared.loads.isEmpty }
        #expect(source.stopped == ["a"])
    }

    @Test func aLoadThatIsLeftAgainIsTheLastThatWasLeft() async throws {
        try await source.pass("a", "b", "c", "a", "d")
        let shown = try await source.show("e")
        try await source.until { source.stopped == ["b"] }
        #expect(source.started == ["a", "b", "c", "d", "e"])
        source.finished = ["a": "a", "c": "c", "d": "d", "e": "photo"]
        #expect(await shown.value == "photo")
        try await source.until { source.shared.loads.isEmpty }
        #expect(source.stopped == ["b"])
    }

    @Test func aViewThatLeavesDoesNotStopTheLoadAnotherWaitsFor() async throws {
        let left = try await source.show("a")
        let stays = try await source.show("a", waiting: 2)
        try await source.hide(left, "a", waiting: 1)
        try await source.pass("b", "c", "d")
        let other = try await source.show("e")
        source.finished = ["a": "photo", "e": "other"]
        #expect(await stays.value == "photo")
        #expect(await other.value == "other")
        #expect(source.stopped.isEmpty)
    }

    @Test func aViewThatComesBackFindsItsLoadStillRunning() async throws {
        try await source.pass("a", "b", "c")
        let back = try await source.show("a")
        try await source.pass("d")
        let other = try await source.show("e")
        source.finished = ["a": "photo", "e": "other"]
        #expect(await back.value == "photo")
        #expect(await other.value == "other")
        #expect(source.started == ["a", "b", "c", "d", "e"])
        #expect(source.stopped.isEmpty)
    }

    @Test func aStoppedLoadStartsAgainForAViewThatComesBack() async throws {
        try await source.pass("a", "b", "c", "d")
        // Both ask before the stopped load has had time to end.
        let other = source.view("e")
        let back = source.view("a")
        try await source.until { source.stopped.contains("a") && source.started.filter { $0 == "a" }.count == 2 }
        // The end of the stopped load leaves the new one in place for the next view.
        let next = try await source.show("a", waiting: 2)
        source.finished = ["a": "photo", "e": "other"]
        #expect(await back.value == "photo")
        #expect(await next.value == "photo")
        #expect(await other.value == "other")
        #expect(source.started.filter { $0 == "a" }.count == 2)
    }

    @Test func aLoadStoppedTooLateToStopLeavesTheNewOneAlone() async throws {
        source.unstoppable = ["a"]
        try await source.pass("a", "b", "c", "d")
        let stopped = try #require(source.shared.loads["a"])
        let other = try await source.show("e")
        #expect(stopped.task.isCancelled)
        #expect(source.shared.loads["a"] == nil)
        let back = try await source.show("a")
        #expect(source.shared.loads["a"]?.id != stopped.id)
        source.finished = ["a": "photo", "e": "other"]
        // It ends with the image, which the app then has in memory.
        #expect(await stopped.task.value == "photo")
        #expect(await back.value == "photo")
        #expect(await other.value == "other")
        #expect(source.shared.loads["a"] == nil)
    }

    @Test func aViewReusedForAnotherPhotoIsNotGivenTheFirst() async throws {
        let first = try await source.show("a")
        let second = try await source.show("a", waiting: 2)
        first.cancel()
        let reused = source.view("b")
        source.finished = ["a": "photo", "b": "other"]
        #expect(await first.value == nil)
        #expect(await second.value == "photo")
        #expect(await reused.value == "other")
    }

    @Test func aViewThatLeftAnEarlierLoadDoesNotCountForTheNextOne() async throws {
        let earlier = try await source.show("a")
        let id = try #require(source.shared.loads["a"]?.id)
        source.finished = ["a": "photo"]
        #expect(await earlier.value == "photo")
        source.finished = [:]
        let view = try await source.show("a")
        source.shared.leave("a", id)
        #expect(source.shared.loads["a"]?.waiting == 1)
        source.finished = ["a": "new photo"]
        #expect(await view.value == "new photo")
    }

    @Test func aLoadThatFailedIsTriedAgain() async {
        let shared = SharedLoads<String>()
        #expect(await shared.value(for: "a") { nil } == nil)
        #expect(await shared.value(for: "a") { "photo" } == "photo")
    }
}
