import Foundation
import Testing
@testable import KondisCore

/// When the feed is loaded again without anybody asking.
struct FeedAgeTests {
    private let start = ContinuousClock.now

    @Test func theFeedIsOldAfterAMinute() {
        var age = FeedAge()
        age.loaded(at: start)
        #expect(!age.isOld(failed: false, at: start))
        #expect(!age.isOld(failed: false, at: start + .seconds(59)))
        #expect(age.isOld(failed: false, at: start + .seconds(60)))
        #expect(age.isOld(failed: false, at: start + .seconds(8 * 3600)))

        age.loaded(at: start + .seconds(8 * 3600))
        #expect(!age.isOld(failed: false, at: start + .seconds(8 * 3600 + 10)))
    }

    @Test func aFeedOnItsWayIsNotAskedForTwice() {
        #expect(!FeedAge().isOld(failed: false))
        var age = FeedAge()
        age.expire()
        #expect(!age.isOld(failed: false))
    }

    @Test func aFeedThatMissesSomethingIsOldUntilItIsLoaded() {
        var age = FeedAge()
        age.loaded(at: start)
        age.expire(at: start + .seconds(5))
        #expect(age.isOld(failed: false, at: start + .seconds(5)))
        age.loaded(at: start + .seconds(6))
        #expect(!age.isOld(failed: false, at: start + .seconds(6)))
    }

    @Test func aFeedThatFailedIsOldAtOnce() {
        var age = FeedAge()
        #expect(age.isOld(failed: true))
        age.loaded(at: start)
        #expect(age.isOld(failed: true, at: start))
    }
}
