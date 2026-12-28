import Foundation
import Testing
@testable import KondisCore

struct PhotoEditsTests {
    private let photos = [
        ActivityImage(id: "a", sortOrder: 0),
        ActivityImage(id: "b", sortOrder: 1),
        ActivityImage(id: "c", sortOrder: 2),
    ]

    @Test func untouchedPhotosAskForNothing() {
        #expect(PhotoChanges.between(original: photos, kept: ["a", "b", "c"]).isEmpty)
    }

    @Test func removingAPhotoLeavesTheOthersNumbersAlone() {
        #expect(PhotoChanges.between(original: photos, kept: ["a", "c"]) == PhotoChanges(remove: ["b"]))
    }

    @Test func reorderingSendsOnlyThePhotosThatMoved() {
        #expect(
            PhotoChanges.between(original: photos, kept: ["c", "b", "a"])
                == PhotoChanges(reorder: [.init(id: "c", sortOrder: 0), .init(id: "a", sortOrder: 2)])
        )
    }

    @Test func keptPhotosAreNumberedFromZeroAfterARemovalAndAMove() {
        let gappy = [
            ActivityImage(id: "a", sortOrder: 0),
            ActivityImage(id: "b", sortOrder: 4),
            ActivityImage(id: "c", sortOrder: 9),
        ]
        #expect(
            PhotoChanges.between(original: gappy, kept: ["c", "a"])
                == PhotoChanges(remove: ["b"], reorder: [.init(id: "c", sortOrder: 0), .init(id: "a", sortOrder: 1)])
        )
    }

    @Test func unknownPhotosAreIgnored() {
        #expect(PhotoChanges.between(original: photos, kept: ["a", "z", "b", "c"]).isEmpty)
    }

    /// A server that answers only when told, and the changes it was sent in the order they came.
    private actor SlowServer {
        private(set) var sent: [String] = []
        private var answers: [String: CheckedContinuation<Void, any Error>] = [:]
        private var arrivals: [(count: Int, continuation: CheckedContinuation<Void, Never>)] = []

        func request(_ name: String) async throws {
            try await withCheckedThrowingContinuation { answer in
                sent.append(name)
                answers[name] = answer
                for arrival in arrivals where arrival.count <= sent.count { arrival.continuation.resume() }
                arrivals.removeAll { $0.count <= sent.count }
            }
        }

        /// Returns once [count] requests have come in, with all that have.
        func arrived(_ count: Int) async -> Set<String> {
            if sent.count < count {
                await withCheckedContinuation { arrivals.append((count, $0)) }
            }
            return Set(sent)
        }

        func answer(_ name: String, with result: Result<Void, any Error> = .success(())) {
            answers.removeValue(forKey: name)?.resume(with: result)
        }

        nonisolated func save(_ changes: PhotoChanges) -> Task<Void, any Error> {
            Task {
                try await changes.send(
                    remove: { try await self.request("remove \($0)") },
                    reorder: { try await self.request("\($0.id) to \($0.sortOrder)") }
                )
            }
        }
    }

    private func places(_ ids: String...) -> [PhotoChanges.PhotoPlace] {
        ids.enumerated().map { .init(id: $1, sortOrder: $0) }
    }

    @Test(.timeLimit(.minutes(1))) func fourPhotosAreOnTheirWayAtMost() async throws {
        let server = SlowServer()
        let saved = server.save(PhotoChanges(reorder: places("a", "b", "c", "d", "e", "f")))
        #expect(await server.arrived(4) == ["a to 0", "b to 1", "c to 2", "d to 3"])
        await server.answer("c to 2")
        #expect(await server.arrived(5).contains("e to 4"))
        #expect(await server.sent.count == 5)
        for name in ["a to 0", "b to 1", "d to 3", "e to 4"] { await server.answer(name) }
        #expect(await server.arrived(6).contains("f to 5"))
        await server.answer("f to 5")
        try await saved.value
    }

    @Test(.timeLimit(.minutes(1))) func noPhotoMovesBeforeEveryRemovalHasEnded() async throws {
        let server = SlowServer()
        let saved = server.save(PhotoChanges(remove: ["x", "y"], reorder: places("a")))
        #expect(await server.arrived(2) == ["remove x", "remove y"])
        await server.answer("remove y")
        #expect(await server.sent.count == 2)
        await server.answer("remove x")
        #expect(await server.arrived(3).contains("a to 0"))
        await server.answer("a to 0")
        try await saved.value
    }

    @Test(.timeLimit(.minutes(1))) func afterAFailureNoMoreAreSent() async throws {
        let server = SlowServer()
        let saved = server.save(PhotoChanges(remove: ["v", "w", "x", "y", "z"], reorder: places("a")))
        let sent = await server.arrived(4)
        #expect(sent == ["remove v", "remove w", "remove x", "remove y"])
        for name in sent { await server.answer(name, with: .failure(HTTPError(status: 503))) }
        await #expect(throws: HTTPError(status: 503)) { try await saved.value }
        #expect(await server.sent.count == 4)
    }

    @Test(.timeLimit(.minutes(1))) func aPhotoThatIsGoneAlreadyIsNoFailure() async throws {
        let server = SlowServer()
        let saved = server.save(PhotoChanges(remove: ["x"], reorder: places("a", "b")))
        _ = await server.arrived(1)
        await server.answer("remove x", with: .failure(HTTPError(status: 404)))
        _ = await server.arrived(3)
        await server.answer("a to 0", with: .failure(HTTPError(status: 404)))
        await server.answer("b to 1")
        try await saved.value
    }
}
