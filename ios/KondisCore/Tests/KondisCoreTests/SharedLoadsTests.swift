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

        /// A view that shows [key].
        func view(_ key: String) -> Task<String?, Never> {
            Task {
                await shared.value(for: key) { [self] in
                    started.append(key)
                    while !Task.isCancelled {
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

    @Test func aLoadEveryViewHasLeftIsStoppedWhenAnotherStarts() async throws {
        let passed = try await source.show("passed")
        try await source.hide(passed, "passed")
        let shown = try await source.show("shown")
        try await source.until { source.stopped == ["passed"] }
        #expect(await passed.value == nil)
        source.finished["shown"] = "photo"
        #expect(await shown.value == "photo")
    }

    @Test func aViewThatLeavesDoesNotStopTheLoadAnotherWaitsFor() async throws {
        let left = try await source.show("a")
        let stays = try await source.show("a", waiting: 2)
        try await source.hide(left, "a", waiting: 1)
        let other = try await source.show("b")
        source.finished = ["a": "photo", "b": "other"]
        #expect(await stays.value == "photo")
        #expect(await other.value == "other")
        #expect(source.stopped.isEmpty)
    }

    @Test func aViewThatComesBackFindsItsLoadStillRunning() async throws {
        let left = try await source.show("a")
        try await source.hide(left, "a")
        let back = try await source.show("a")
        let other = try await source.show("b")
        source.finished = ["a": "photo", "b": "other"]
        #expect(await back.value == "photo")
        #expect(await other.value == "other")
        #expect(source.started == ["a", "b"])
        #expect(source.stopped.isEmpty)
    }

    @Test func aStoppedLoadStartsAgainForAViewThatComesBack() async throws {
        let left = try await source.show("a")
        try await source.hide(left, "a")
        // Both ask before the stopped load has had time to end.
        let other = source.view("b")
        let back = source.view("a")
        try await source.until { source.stopped == ["a"] && source.started.count == 3 }
        #expect(await left.value == nil)
        // The end of the stopped load leaves the new one in place for the next view.
        let next = try await source.show("a", waiting: 2)
        source.finished = ["a": "photo", "b": "other"]
        #expect(await back.value == "photo")
        #expect(await next.value == "photo")
        #expect(await other.value == "other")
        #expect(source.started.filter { $0 == "a" }.count == 2)
    }

    @Test func aLoadThatFailedIsTriedAgain() async {
        let shared = SharedLoads<String>()
        #expect(await shared.value(for: "a") { nil } == nil)
        #expect(await shared.value(for: "a") { "photo" } == "photo")
    }
}
