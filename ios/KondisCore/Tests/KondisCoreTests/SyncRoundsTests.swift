import Foundation
import Testing
@testable import KondisCore

struct SyncRoundsTests {
    private let rounds = SyncRounds()
    private let count = LockedCount()

    /// Another call, as from a network that came back. It returns at once during a round.
    private func ask() async {
        await rounds.run {
            Issue.record("Two rounds at once")
        } isNeeded: {
            true
        }
    }

    @Test func oneCallIsOneRound() async {
        await rounds.run {
            count.add()
        } isNeeded: {
            true
        }
        #expect(count.value == 1)
        await rounds.run {
            count.add()
        } isNeeded: {
            true
        }
        #expect(count.value == 2)
    }

    @Test func callsDuringARoundMakeOneMore() async {
        await rounds.run {
            if count.add() == 1 {
                for _ in 0 ..< 100 { await ask() }
            }
        } isNeeded: {
            true
        }
        #expect(count.value == 2)
    }

    @Test func aNetworkThatComesAndGoesMakesOneRoundPerChangeAtMost() async {
        await rounds.run {
            if count.add() <= 5 { await ask() }
        } isNeeded: {
            true
        }
        #expect(count.value == 6)
    }

    @Test func nothingMoreIsDoneWhenEverythingWasSent() async {
        await rounds.run {
            count.add()
            await ask()
        } isNeeded: {
            false
        }
        #expect(count.value == 1)
    }

    @Test func signingOutDuringARoundEndsIt() async {
        let signedIn = LockedFlag(true)
        await rounds.run {
            count.add()
            await ask()
            signedIn.value = false
        } isNeeded: {
            signedIn.value
        }
        #expect(count.value == 1)
        // The next account's sync is not held up by it.
        await rounds.run {
            count.add()
        } isNeeded: {
            true
        }
        #expect(count.value == 2)
    }

    @Test func aCallWhileLookingWhatIsLeftIsNotLost() async {
        let looked = LockedCount()
        await rounds.run {
            if count.add() == 1 { await ask() }
        } isNeeded: {
            // Something is queued right after the first look found nothing.
            guard looked.add() == 1 else { return true }
            await ask()
            return false
        }
        #expect(count.value == 2)
    }

    @Test func aCancelledSyncStopsAndTheNextOneRuns() async {
        let task = Task {
            await rounds.run {
                count.add()
                await ask()
                withUnsafeCurrentTask { $0?.cancel() }
            } isNeeded: {
                true
            }
        }
        await task.value
        #expect(count.value == 1)
        await rounds.run {
            count.add()
        } isNeeded: {
            true
        }
        #expect(count.value == 2)
    }
}

private final class LockedCount: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    var value: Int { lock.withLock { count } }

    @discardableResult
    func add() -> Int {
        lock.withLock {
            count += 1
            return count
        }
    }
}
