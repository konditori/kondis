import Foundation
import Testing
@testable import KondisCore

struct ActivityFeedCopyTests {
    private let account = "https://kondis.example|u1"

    /// Every field the feed and the detail share, so that one left out shows.
    private let card = Activity(
        id: "a", sport: "run", name: "From the feed", description: "Windy", excludeFromRankings: true, tags: ["race"],
        startedAt: "2026-01-01T00:00:00Z", timezoneOffsetMinutes: 60, metrics: ActivityMetrics(elapsedTime: 600, distance: 2000),
        createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z",
        track: Track(coordinates: [[18, 59], [18.1, 59]]), images: [ActivityImage(id: "i1")], userId: "u2",
        athlete: SocialUser(id: "u2", firstName: "Bo", lastName: "B"), likeCount: 2, commentCount: 3, viewerLiked: false,
        strength: StrengthSummary(durationSeconds: 600, workingSets: 3, reps: 15, volumeKg: 900, recordCount: 0, workoutId: "w"),
        location: GeoPoint(latitude: 59, longitude: 18)
    )

    private func detail() throws -> ActivityDetail {
        try KondisJSON.decoder().decode(ActivityDetail.self, from: Data("""
        {"id":"a","sport":"run","name":"From the server","startedAt":"2026-01-01T00:00:00Z"}
        """.utf8))
    }

    private func held() -> ActivityFeedCopy {
        var copy = ActivityFeedCopy()
        copy.hold(card, accountKey: account)
        return copy
    }

    @Test func showsWhatTheFeedHasAndSaysTheRestIsMissing() throws {
        let shown = try #require(held().shown(detail: nil, card: card, accountKey: account))
        #expect(!shown.isComplete)
        #expect(shown.activity.summary() == card)
        #expect(shown.activity.analysis == nil)
        #expect(shown.activity.bestEfforts == nil)
        #expect(shown.activity.matchedRouteCount == nil)
    }

    @Test func aDetailWins() throws {
        let detail = try detail()
        let whole = ShownActivity(activity: detail, isComplete: true)
        #expect(held().shown(detail: detail, card: card, accountKey: account) == whole)
        #expect(ActivityFeedCopy().shown(detail: detail, card: nil, accountKey: nil) == whole)
    }

    /// The page holds the copy only once it knows that no detail is stored: until then the feed's card alone
    /// must not show, or it would flash by before the detail.
    @Test func nothingShowsBeforeItIsHeld() {
        #expect(ActivityFeedCopy().shown(detail: nil, card: card, accountKey: account) == nil)
        var copy = ActivityFeedCopy()
        copy.hold(nil, accountKey: account)
        #expect(copy.shown(detail: nil, card: nil, accountKey: account) == nil)
    }

    @Test func staysWhenTheFeedDropsTheActivity() {
        var copy = held()
        #expect(copy.shown(detail: nil, card: nil, accountKey: account)?.activity.name == "From the feed")
        copy.hold(nil, accountKey: account)
        #expect(copy.shown(detail: nil, card: nil, accountKey: account)?.activity.name == "From the feed")
    }

    @Test func goesWithItsAccount() {
        var copy = held()
        for other in ["https://kondis.example|u2", "https://other.example|u1", nil] {
            #expect(copy.shown(detail: nil, card: nil, accountKey: other) == nil)
            #expect(copy.shown(detail: nil, card: card, accountKey: other) == nil)
            // A reload for the other account, whose feed does not have the activity, does not hand it over.
            copy.hold(nil, accountKey: other)
            #expect(copy.shown(detail: nil, card: nil, accountKey: other) == nil)
        }
        var signedOut = ActivityFeedCopy()
        signedOut.hold(card, accountKey: nil)
        #expect(signedOut.shown(detail: nil, card: card, accountKey: nil) == nil)
    }

    @Test func aLikeShowsOnceWhetherTheFeedStillHasTheActivityOrNot() {
        var copy = held()
        copy.applyLikeCount(3, liked: true)
        var liked = card
        liked.likeCount = 3
        liked.viewerLiked = true
        for card in [liked, nil] {
            let shown = copy.shown(detail: nil, card: card, accountKey: account)?.activity
            #expect(shown?.likeCount == 3)
            #expect(shown?.viewerLiked == true)
        }
        // A live event brings the count alone; whose like it was is not said.
        copy.applyLikeCount(4)
        let shown = copy.shown(detail: nil, card: nil, accountKey: account)?.activity
        #expect(shown?.likeCount == 4)
        #expect(shown?.viewerLiked == true)
    }

    @Test func aLikeMadeInTheFeedShows() {
        var liked = card
        liked.likeCount = 3
        #expect(held().shown(detail: nil, card: liked, accountKey: account)?.activity.likeCount == 3)
    }

    @Test(arguments: [400, 401, 403, 404, 410, 499])
    func goesWhenTheServerRefusesTheActivity(status: Int) throws {
        var copy = held()
        copy.detailFailed(HTTPError(status: status))
        #expect(copy.shown(detail: nil, card: card, accountKey: account) == nil)
        // Nor does another try bring it back; only the detail does.
        copy.hold(card, accountKey: account)
        #expect(copy.shown(detail: nil, card: card, accountKey: account) == nil)
        #expect(copy.shown(detail: try detail(), card: card, accountKey: account)?.isComplete == true)
    }

    @Test func staysAfterAnyOtherFailure() {
        var copy = held()
        copy.detailFailed(HTTPError(status: 302))
        copy.detailFailed(HTTPError(status: 500))
        copy.detailFailed(HTTPError(status: 503))
        copy.detailFailed(URLError(.notConnectedToInternet))
        copy.detailFailed(KondisError("Unreadable"))
        #expect(copy.shown(detail: nil, card: card, accountKey: account)?.isComplete == false)
    }
}
