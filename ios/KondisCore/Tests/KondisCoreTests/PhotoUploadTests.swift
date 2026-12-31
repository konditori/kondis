import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

struct PhotoUploadTests {
    /// A server that fails each photo with the given errors, in turn, before it takes it.
    private actor Server {
        private(set) var tries: [Int] = []
        private(set) var stored: [Int] = []
        private(set) var waits: [TimeInterval] = []
        private var failures: [Int: [any Error]]

        init(_ failures: [Int: [any Error]]) { self.failures = failures }

        func take(_ number: Int) throws {
            tries.append(number)
            if failures[number]?.isEmpty == false, let error = failures[number]?.removeFirst() { throw error }
            stored.append(number)
        }

        func wait(_ seconds: TimeInterval) { waits.append(seconds) }

        nonisolated func send(_ numbers: ClosedRange<Int>) async throws -> FailedPhotos {
            try await sendPhotos(Array(numbers), sleep: { await self.wait($0) }, send: { try await self.take($0) })
        }
    }

    private func forever(_ error: any Error) -> [any Error] { Array(repeating: error, count: 100) }

    @Test func thePhotosAfterOneThatIsTooLargeAreSent() async throws {
        let server = Server([2: forever(HTTPError(status: 413))])
        #expect(try await server.send(1 ... 4) == FailedPhotos(tooLarge: [2]))
        #expect(await server.tries == [1, 2, 3, 4])
        #expect(await server.stored == [1, 3, 4])
        #expect(await server.waits.isEmpty)
    }

    @Test(arguments: [400, 409, 415, 422]) func aRefusedPhotoIsSentOnceAndStopsNoOther(status: Int) async throws {
        let server = Server([1: forever(HTTPError(status: status))])
        #expect(try await server.send(1 ... 3) == FailedPhotos(refused: [1], reason: "HTTP \(status)"))
        #expect(await server.tries == [1, 2, 3])
    }

    @Test(arguments: [408, 429, 500, 503, nil]) func aPhotoThatDidNotArriveIsSentAgainBeforeTheNext(status: Int?) async throws {
        let error: any Error = status.map { HTTPError(status: $0) } ?? URLError(.networkConnectionLost)
        let server = Server([2: [error, error, error]])
        #expect(try await server.send(1 ... 3).isEmpty)
        #expect(await server.waits == [1, 4, 10])
        #expect(await server.stored == [1, 2, 3])
    }

    @Test func aLongOutageStopsAfterFifteenSecondsOfWaiting() async throws {
        let server = Server(Dictionary(uniqueKeysWithValues: (3 ... 45).map { ($0, forever(URLError(.notConnectedToInternet))) }))
        let failed = try await server.send(1 ... 45)
        #expect(failed.unsent == Array(3 ... 45))
        #expect(failed.canRetry)
        #expect(await server.tries == [1, 2, 3, 3, 3, 3])
        #expect(await server.waits.reduce(0, +) == 15)
    }

    @Test func aTimeOutIsNotTriedAgain() async throws {
        let server = Server([2: forever(URLError(.timedOut))])
        let failed = try await server.send(1 ... 4)
        #expect(failed.unsent == [2, 3, 4])
        #expect(failed.canRetry)
        #expect(await server.tries == [1, 2])
        #expect(await server.waits.isEmpty)
    }

    @Test func aPhotoTheServerAlwaysFailsOnStopsNoOther() async throws {
        let server = Server([3: forever(HTTPError(status: 500))])
        #expect(try await server.send(1 ... 6) == FailedPhotos(unsent: [3], canRetry: true, reason: "HTTP 500"))
        #expect(await server.stored == [1, 2, 4, 5, 6])
        #expect(await server.waits == [1, 4, 10])
    }

    @Test func twoSuchPhotosApartAreBothTriedAgainAndStopNoOther() async throws {
        let server = Server([2: forever(HTTPError(status: 500)), 4: forever(HTTPError(status: 503))])
        #expect(try await server.send(1 ... 6).unsent == [2, 4])
        #expect(await server.stored == [1, 3, 5, 6])
        #expect(await server.tries.filter { $0 == 4 }.count == 4)
    }

    @Test(arguments: [HTTPError(status: 503), URLError(.networkConnectionLost), URLError(.timedOut)] as [any Error])
    func errorsForAPhotoAndNoneBetterForTheNextStopTheRest(error: any Error) async throws {
        let server = Server([3: forever(HTTPError(status: 503)), 4: forever(error)])
        let failed = try await server.send(1 ... 6)
        #expect(failed.unsent == [3, 4, 5, 6])
        #expect(failed.canRetry)
        #expect(await server.tries == [1, 2, 3, 3, 3, 3, 4])
        #expect(await server.waits.reduce(0, +) == 15)
    }

    @Test func aRefusedPhotoIsNoSignThatTheServerIsBack() async throws {
        let away = forever(HTTPError(status: 502))
        let server = Server([1: away, 2: forever(HTTPError(status: 413)), 3: away])
        let failed = try await server.send(1 ... 5)
        #expect(failed.tooLarge == [2])
        #expect(failed.unsent == [1, 3, 4, 5])
        #expect(await server.tries == [1, 1, 1, 1, 2, 3])
    }

    @Test(arguments: ["8f1e2d3c", nil]) func aPhotoAFirewallRefusedStopsNoOther(ray: String?) async throws {
        let headers = ray.map { ["CF-RAY": $0] } ?? [:]
        let page = HTTPError(status: 403, body: Data("<!DOCTYPE html>".utf8), headers: headers)
        let server = Server([2: forever(page)])
        #expect(try await server.send(1 ... 3) == FailedPhotos(refused: [2], blocked: TakeoutFirewallBlock(ray: ray)))
        #expect(await server.tries == [1, 2, 3])
    }

    @Test(arguments: [401, 403, 404, nil]) func aLostSessionStopsAtOnce(status: Int?) async throws {
        let error: any Error = status.map { HTTPError(status: $0) } ?? SignedOutError()
        let server = Server([2: forever(error)])
        let failed = try await server.send(1 ... 4)
        #expect(failed.unsent == [2, 3, 4])
        #expect(!failed.canRetry)
        #expect(await server.tries == [1, 2])
        #expect(await server.waits.isEmpty)
    }

    @Test func aPhotoThatCannotBeReadStopsNoOtherAndCanBeTriedAgain() async throws {
        let server = Server([2: forever(UnreadablePhotoError())])
        let failed = try await server.send(1 ... 3)
        #expect(failed.unsent == [2])
        #expect(failed.canRetry)
        #expect(await server.tries == [1, 2, 3])
    }

    @Test func aCancelledUploadIsNoFailure() async {
        let server = Server([2: forever(CancellationError())])
        await #expect(throws: CancellationError.self) { try await server.send(1 ... 3) }
        #expect(await server.tries == [1, 2])
    }

    @Test func anotherTryKeepsNamingThePhotosThatFailedForGood() {
        let before = FailedPhotos(tooLarge: [1], refused: [2], unsent: [3, 4], canRetry: true, reason: "HTTP 503")
        #expect(FailedPhotos().after(before) == FailedPhotos(tooLarge: [1], refused: [2], reason: "HTTP 503"))
        #expect(FailedPhotos(tooLarge: [3]).after(FailedPhotos(unsent: [3])) == FailedPhotos(tooLarge: [3]))
    }
}
