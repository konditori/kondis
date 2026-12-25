import Foundation
import Testing
@testable import KondisCore

struct EventsReconnectTests {
    private let start = ContinuousClock.now

    @Test func theWaitDoublesUpToHalfAMinute() {
        for (failures, most) in [1, 2, 4, 8, 16, 30, 30].enumerated() {
            #expect(ReconnectBackoff.delay(failures: failures, jitter: 1) == .seconds(most))
            for _ in 0 ..< 200 {
                let delay = ReconnectBackoff.delay(failures: failures)
                #expect(delay >= .seconds(most) / 2 && delay <= .seconds(most))
            }
        }
        #expect(ReconnectBackoff.delay(failures: 1_000_000, jitter: 1) == .seconds(30))
    }

    @Test func theWaitIsNotTheSameEveryTime() {
        #expect(Set((0 ..< 50).map { _ in ReconnectBackoff.delay(failures: 5) }).count > 1)
    }

    @Test func attemptsThatKeepFailingWaitLonger() {
        var backoff = ReconnectBackoff()
        for most in [1, 2, 4, 8, 16, 30, 30] {
            let delay = backoff.closed(at: start)
            #expect(delay >= .seconds(most) / 2 && delay <= .seconds(most))
        }
    }

    @Test func aConnectionThatHeldStartsOver() {
        var backoff = failed(times: 6)
        backoff.connected(at: start)
        #expect(backoff.closed(at: start + .seconds(10)) <= .seconds(1))
        #expect(backoff.closed(at: start + .seconds(11)) >= .seconds(1))
    }

    @Test func aConnectionThatDropsAtOnceDoesNot() {
        var backoff = failed(times: 6)
        backoff.connected(at: start)
        #expect(backoff.closed(at: start + .seconds(9)) >= .seconds(15))
        // Nor does the time since it opened count for the attempts after it.
        #expect(backoff.closed(at: start + .seconds(60)) >= .seconds(15))
    }

    @Test func anHourWithoutAServerTakesFewAttempts() {
        var backoff = ReconnectBackoff()
        var now = start
        var attempts = 0
        while now < start + .seconds(3600) {
            attempts += 1
            now += backoff.closed(at: now)
        }
        #expect(attempts <= 250)
    }

    @Test(.timeLimit(.minutes(1))) func retryNowEndsEveryWait() async {
        let waits = ReconnectWaits()
        async let first: Void = waits.wait(for: .seconds(3600))
        async let second: Void = waits.wait(for: .seconds(3600))
        while await waits.waiting < 2 {
            await Task.yield()
        }
        await waits.retryNow()
        _ = await (first, second)
        #expect(await waits.waiting == 0)
    }

    @Test(.timeLimit(.minutes(1))) func cancellingTheTaskEndsItsWaitOnly() async {
        let waits = ReconnectWaits()
        let cancelled = Task { await waits.wait(for: .seconds(3600)) }
        let other = Task { await waits.wait(for: .seconds(3600)) }
        while await waits.waiting < 2 {
            await Task.yield()
        }
        cancelled.cancel()
        await cancelled.value
        #expect(await waits.waiting == 1)
        await waits.retryNow()
        await other.value
    }

    @Test func aWaitTakesItsTimeAfterAnEarlierRetryNow() async {
        let waits = ReconnectWaits()
        await waits.retryNow()
        let began = ContinuousClock.now
        await waits.wait(for: .milliseconds(50))
        #expect(ContinuousClock.now - began >= .milliseconds(50))
    }

    private func failed(times: Int) -> ReconnectBackoff {
        var backoff = ReconnectBackoff()
        for _ in 0 ..< times {
            _ = backoff.closed(at: start)
        }
        return backoff
    }
}
