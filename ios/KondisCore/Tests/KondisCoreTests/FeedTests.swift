import Foundation
import Testing
@testable import KondisCore

struct FeedCardTests {
    private let en = Locale(identifier: "en_US")
    private let utc = TimeZone(identifier: "UTC") ?? .current

    @Test func runsShowPaceAndRidesSpeed() {
        let metrics = ActivityMetrics(elapsedTime: 1900, movingTime: 1800, distance: 6000, avgSpeed: 1000.0 / 300)
        let run = Activity(id: "r", sport: "trail_run", startedAt: "2026-01-01T00:00:00Z", metrics: metrics)
        #expect(activityCardStats(run, units: .metric, locale: en) == [
            CardStat(labelKey: "distance", value: "6.00 km"),
            CardStat(labelKey: "pace", value: "5:00 /km"),
            CardStat(labelKey: "time", value: "30:00"),
        ])
        let ride = Activity(id: "b", sport: "ride", startedAt: "2026-01-01T00:00:00Z", metrics: metrics)
        #expect(activityCardStats(ride, units: .metric, locale: en)[1] == CardStat(labelKey: "speed", value: "12.0 km/h"))
        let bare = Activity(id: "x", sport: "walk", startedAt: "2026-01-01T00:00:00Z")
        #expect(activityCardStats(bare, units: .metric).map(\.value) == ["—", "—", "—"])
    }

    @Test func strengthShowsTimeSetsAndVolumeInItsOwnUnit() {
        var workout = Activity(id: "s", sport: "weight_training", startedAt: "2026-01-01T00:00:00Z")
        workout.strength = StrengthSummary(
            durationSeconds: 3725,
            workingSets: 18,
            reps: 90,
            volumeKg: 4535.9237,
            recordCount: 0,
            weightUnit: "lb"
        )
        #expect(activityCardStats(workout, units: .metric) == [
            CardStat(labelKey: "strength_duration", value: "1:02:05"),
            CardStat(labelKey: "strength_sets", value: "18"),
            CardStat(labelKey: "strength_volume", value: "10000 lb"),
        ])
        workout.strength?.weightUnit = nil
        #expect(activityCardStats(workout, units: .metric)[2].value == "4535.92 kg")
        // Warm-ups and failed sets count too, once the server says how many sets there were in all.
        workout.strength?.setCount = 24
        #expect(activityCardStats(workout, units: .metric)[1] == CardStat(labelKey: "strength_sets", value: "24"))
    }

    @Test func datesSayTodayAndYesterday() {
        let now = KondisDate.parse("2026-03-31T20:00:00Z") ?? Date()
        #expect(feedDate("2026-03-31T07:05:00Z", now: now, locale: en, timeZone: utc) == .today(time: "7:05\u{202F}AM")
            || feedDate("2026-03-31T07:05:00Z", now: now, locale: en, timeZone: utc) == .today(time: "7:05 AM"))
        if case .yesterday = feedDate("2026-03-30T23:59:00Z", now: now, locale: en, timeZone: utc) {} else {
            Issue.record("Expected yesterday")
        }
        if case .other = feedDate("2026-03-29T12:00:00Z", now: now, locale: en, timeZone: utc) {} else {
            Issue.record("Expected a date")
        }
        #expect(feedDate("not a date", now: now) == .other("not a date"))
    }

    @Test func tagsAndInitials() {
        #expect(tagLabel("long_run") == "Long run")
        #expect(tagLabel("") == "")
        #expect(initials(of: "Ada Lovelace") == "AL")
        #expect(initials(of: "  ada  ") == "A")
        #expect(initials(of: "Jean Paul Sartre") == "JS")
        #expect(initials(of: nil) == "?")
        #expect(initials(of: " ") == "?")
    }

    @Test func visualsPutTheMapFirst() {
        var activity = Activity(id: "a", sport: "run", startedAt: "2026-01-01T00:00:00Z")
        #expect(cardVisuals(activity).isEmpty)
        activity.track = Track(coordinates: [[18, 59]])
        activity.images = [ActivityImage(id: "i", thumbnail: "/t")]
        #expect(cardVisuals(activity).map(\.id) == ["image-i"])
        activity.track = Track(coordinates: [[18, 59], [18.1, 59.1]])
        #expect(cardVisuals(activity).map(\.id) == ["map", "image-i"])
        #expect(slidePath(ActivityImage(id: "i", thumbnail: "/t", original: "/o")) == "/o")
    }

    @Test func feedFormats() {
        #expect(FeedFormat.weight(kg: 102.5, unit: "kg") == "102.5 kg")
        #expect(FeedFormat.weight(kg: 100, unit: "lb") == "220.46 lb")
        #expect(FeedFormat.weight(kg: 0, unit: "kg") == "0 kg")
        #expect(FeedFormat.clock(245) == "04:05")
        #expect(FeedFormat.clock(3723) == "1:02:03")
        #expect(FeedFormat.clock(-4) == "00:00")
        #expect(FeedFormat.liveElapsed(
            startedAt: "2026-01-01T10:00:00Z", pausedAt: "2026-01-01T10:10:00Z", pausedSeconds: 60
        ) == 540)
        let now = KondisDate.parse("2026-01-01T10:01:00.500Z") ?? Date()
        #expect(FeedFormat.liveElapsed(startedAt: "2026-01-01T10:00:00Z", pausedAt: nil, pausedSeconds: 0, now: now) == 60)
        #expect(FeedFormat.liveSet(exerciseName: "Bench", weightKg: 80, unit: "kg", reps: 5, repsUnit: "reps")
            == "Bench 80 kg × 5")
        #expect(FeedFormat.liveSet(exerciseName: "Pull-up", weightKg: nil, unit: "kg", reps: 8, repsUnit: "reps")
            == "Pull-up 8 reps")
    }
}

struct FeedCacheTests {
    private func activity(_ id: String, _ startedAt: String, name: String? = nil) -> Activity {
        Activity(id: id, sport: "run", name: name, startedAt: startedAt)
    }

    private func detail(_ json: String) throws -> ActivityDetail {
        try KondisJSON.decoder().decode(ActivityDetail.self, from: Data(json.utf8))
    }

    @Test func listsNewestFirstAndSearches() {
        var cache = ActivityCache()
        cache.upsert([
            activity("a", "2026-01-01T00:00:00Z", name: "Morning Run"),
            activity("b", "2026-01-03T00:00:00Z", name: "Long one"),
            activity("c", "2026-01-03T00:00:00Z"),
        ])
        #expect(cache.activities().map(\.id) == ["c", "b", "a"])
        #expect(cache.activities(search: " MORNING ").map(\.id) == ["a"])
        #expect(cache.activities(search: "run").count == 3)
        #expect(cache.activities(search: "", limit: 2).map(\.id) == ["c", "b"])
    }

    @Test func refreshKeepsLocalActivities() {
        var cache = ActivityCache()
        cache.upsert([activity("old", "2026-01-01T00:00:00Z")])
        cache.saveLocal(activity("local-1", "2026-01-02T00:00:00Z"), detail: nil, cachedAt: 1)
        cache.replaceRemote(with: [activity("new", "2026-01-03T00:00:00Z")])
        #expect(cache.activities().map(\.id) == ["new", "local-1"])
        #expect(cache.activities["local-1"]?.isLocal == true)
    }

    @Test func detailsKeepTheFeedsMedals() throws {
        var cache = ActivityCache()
        var card = activity("a", "2026-01-01T00:00:00Z")
        card.topBestEfforts = [BestEffortSummary(type: "5k", value: 1200, overallRank: 1, yearRank: 1)]
        card.achievementCount = 4
        cache.upsert([card])
        let fresh = try detail("""
        {"id":"a","sport":"run","name":"Renamed","startedAt":"2026-01-01T00:00:00Z","likeCount":2}
        """)
        cache.saveDetail(fresh, cachedAt: 10)
        #expect(cache.activity(id: "a")?.name == "Renamed")
        #expect(cache.activity(id: "a")?.topBestEfforts?.first?.type == "5k")
        #expect(cache.activity(id: "a")?.achievementCount == 4)
        #expect(cache.detail(id: "a")?.likeCount == 2)

        cache.applyLikeCount(id: "a", 3, liked: true)
        #expect(cache.activity(id: "a")?.viewerLiked == true)
        #expect(cache.detail(id: "a")?.likeCount == 3)

        cache.remove(id: "a")
        #expect(cache.activity(id: "a") == nil)
        #expect(cache.detail(id: "a") == nil)
    }

    @Test func aDeletedPhotoLeavesTheCardAndTheDetail() throws {
        var cache = ActivityCache()
        cache.saveDetail(try detail("""
        {"id":"a","sport":"run","startedAt":"2026-01-01T00:00:00Z","images":[
         {"id":"i1","sortOrder":0,"status":"ready"},{"id":"i2","sortOrder":1,"status":"ready"}]}
        """), cachedAt: 1)
        cache.removeImage(id: "a", imageId: "i1")
        #expect(cache.detail(id: "a")?.images.map(\.id) == ["i2"])
        #expect(cache.activity(id: "a")?.images.map(\.id) == ["i2"])
    }

    @Test func detailsKeepTheFeedsTrack() throws {
        let full = (0 ..< 1000).map { "[18.\($0 + 1000),59]" }.joined(separator: ",")
        let fresh = try detail("""
        {"id":"a","sport":"run","startedAt":"2026-01-01T00:00:00Z","track":{"type":"LineString","coordinates":[\(full)]}}
        """)
        var cache = ActivityCache()
        var card = activity("a", "2026-01-01T00:00:00Z")
        card.track = Track(coordinates: [[18.1, 59], [18.1999, 59]])
        cache.upsert([card])
        cache.saveDetail(fresh, cachedAt: 1)
        #expect(cache.activity(id: "a")?.track == card.track)
        #expect(cache.detail(id: "a")?.track?.coordinates.count == 1000)

        // Without a feed card the detail's track is thinned to the points a card's map would draw anyway.
        var empty = ActivityCache()
        empty.saveDetail(fresh, cachedAt: 1)
        let thinned = try #require(empty.activity(id: "a")?.track)
        #expect(thinned.coordinates.count == RoutePreviewGeometry.maxPoints)
        #expect(try RoutePreviewGeometry(track: thinned) == RoutePreviewGeometry(track: #require(fresh.track)))

        // A track that is gone from the activity goes from the card too.
        cache.saveDetail(try detail(#"{"id":"a","sport":"run","startedAt":"2026-01-01T00:00:00Z"}"#), cachedAt: 2)
        #expect(cache.activity(id: "a")?.track == nil)
    }

    @Test func holdsTheDetailsUsedLast() throws {
        var cache = ActivityCache()
        for index in 0 ..< ActivityCache.detailLimit {
            cache.saveDetail(try detail(#"{"id":"\#(index)","sport":"run","startedAt":"2026-01-01T00:00:00Z"}"#), cachedAt: 1)
        }
        cache.holdDetail(try #require(cache.details["0"]), id: "0")
        cache.saveDetail(try detail(#"{"id":"new","sport":"run","startedAt":"2026-01-01T00:00:00Z"}"#), cachedAt: 1)
        #expect(cache.details.count == ActivityCache.detailLimit)
        #expect(cache.detail(id: "0") != nil)
        #expect(cache.detail(id: "1") == nil)
        #expect(cache.activity(id: "1") != nil)
    }

    @Test func countsFromEventsAndComments() throws {
        var cache = ActivityCache()
        cache.saveDetail(try detail("""
        {"id":"a","sport":"run","startedAt":"2026-01-01T00:00:00Z","likeCount":2,"commentCount":4,"viewerLiked":true}
        """), cachedAt: 1)
        cache.applyLikeCount(id: "a", 5)
        #expect(cache.activity(id: "a")?.likeCount == 5)
        #expect(cache.detail(id: "a")?.likeCount == 5)
        #expect(cache.detail(id: "a")?.viewerLiked == true)

        #expect(cache.commentCount(id: "a") == 4)
        #expect(cache.commentCount(id: "b") == nil)
        cache.applyCommentCount(id: "a", atLeast: 5)
        cache.applyCommentCount(id: "a", atLeast: 5)
        #expect(cache.activity(id: "a")?.commentCount == 5)
        #expect(cache.detail(id: "a")?.commentCount == 5)
        // The refresh that a live event started already counted this comment and a later one.
        cache.applyCommentCount(id: "a", atLeast: 3)
        #expect(cache.commentCount(id: "a") == 5)
    }

    @Test func uploadedActivityReplacesLocalOne() throws {
        var cache = ActivityCache()
        cache.saveLocal(activity("local-1", "2026-01-02T00:00:00Z"), detail: nil, cachedAt: 1)
        let uploaded = try detail(#"{"id":"r1","sport":"run","startedAt":"2026-01-02T00:00:00Z"}"#)
        cache.replaceLocal(localId: "local-1", with: uploaded, cachedAt: 2)
        #expect(cache.activities().map(\.id) == ["r1"])
        #expect(cache.detail(id: "local-1")?.id == "r1")
    }

    @Test func namesFilesPerAccount() {
        let one = ActivityCache.storeName(accountKey: "https://a.example|u1")
        #expect(one == ActivityCache.storeName(accountKey: "https://a.example|u1"))
        #expect(one != ActivityCache.storeName(accountKey: "https://b.example|u1"))
        #expect(!one.contains("/") && !one.contains(":"))
    }
}

struct ActivityCacheStoreTests {
    private let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("activity-cache-tests-\(UUID().uuidString)", isDirectory: true)
        .appendingPathComponent("activities-1.json")

    private func detail(_ id: String, name: String = "Run") throws -> ActivityDetail {
        try KondisJSON.decoder().decode(ActivityDetail.self, from: Data("""
        {"id":"\(id)","sport":"run","name":"\(name)","startedAt":"2026-01-01T00:00:00Z","likeCount":1}
        """.utf8))
    }

    private func cleanUp() { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }

    private func detailFileCount() throws -> Int {
        try FileManager.default.contentsOfDirectory(atPath: url.deletingPathExtension().path).count
    }

    @Test func keepsTheFeedAndDetailsApart() async throws {
        defer { cleanUp() }
        let store = ActivityCacheStore(url: url)
        #expect(await store.load() == ActivityCache())
        var cache = ActivityCache()
        cache.saveDetail(try detail("a"), cachedAt: 10)
        store.saveFeed(cache)
        store.saveDetail(CachedDetail(detail: try detail("a"), cachedAt: 10), id: "a")
        #expect(await store.detail(id: "a") == cache.details["a"])
        #expect(await store.detail(id: "b") == nil)

        let reopened = ActivityCacheStore(url: url)
        let loaded = await reopened.load()
        #expect(loaded.activities == cache.activities)
        #expect(loaded.details.isEmpty)
        #expect(await reopened.detail(id: "a")?.detail.name == "Run")
        #expect(try !String(contentsOf: url, encoding: .utf8).contains("details"))
    }

    @Test func theNewestFeedIsTheOneSaved() async {
        defer { cleanUp() }
        let store = ActivityCacheStore(url: url)
        for index in 0 ..< 20 {
            var cache = ActivityCache()
            cache.upsert([Activity(id: "a", sport: "run", name: "\(index)", startedAt: "2026-01-01T00:00:00Z")])
            store.saveFeed(cache)
        }
        #expect(await store.load().activity(id: "a")?.name == "19")
    }

    @Test func changesAndRemovesSavedDetails() async throws {
        defer { cleanUp() }
        let store = ActivityCacheStore(url: url)
        store.saveDetail(CachedDetail(detail: try detail("a"), cachedAt: 10), id: "a")
        store.updateDetail(id: "a") { $0.likeCount = 7 }
        store.updateDetail(id: "never-opened") { $0.likeCount = 7 }
        #expect(await store.detail(id: "a")?.detail.likeCount == 7)
        #expect(await store.detail(id: "a")?.cachedAt == 10)
        #expect(await store.detail(id: "never-opened") == nil)
        store.removeDetail(id: "a")
        #expect(await store.detail(id: "a") == nil)
    }

    @Test func dropsTheDetailsSavedLongestAgo() async throws {
        defer { cleanUp() }
        let store = ActivityCacheStore(url: url)
        // Saved newest first, so the order of writing alone would drop the wrong ones.
        for index in (0 ..< ActivityCacheStore.detailLimit + 5).reversed() {
            store.saveDetail(CachedDetail(detail: try detail("\(index)"), cachedAt: Double(1000 + index)), id: "\(index)")
        }
        store.saveDetail(CachedDetail(detail: try detail("last"), cachedAt: 5000), id: "last")
        await store.flush()
        #expect(try detailFileCount() == ActivityCacheStore.detailLimit)
        #expect(await store.detail(id: "last") != nil)
        #expect(await store.detail(id: "\(ActivityCacheStore.detailLimit + 4)") != nil)
        #expect(await store.detail(id: "5") == nil)
    }

    /// The single file older versions wrote, with the details and their unused analysis route.
    @Test func splitsTheOldCombinedFile() async throws {
        defer { cleanUp() }
        let old = try detail("a", name: "Old")
        var details: [String: JSONValue] = [:]
        for index in 0 ..< ActivityCacheStore.detailLimit + 5 {
            details["d\(index)"] = ["cachedAt": .number(Double(index)), "detail": [
                "id": .string("d\(index)"), "sport": "run", "startedAt": "2026-01-01T00:00:00Z",
                "analysis": ["splits": [], "profile": [], "route": [["time": 0, "coordinate": [18, 59]]]],
            ]]
        }
        let card = try KondisJSON.encoder().encode(CachedActivity(activity: old.summary()))
        let file: JSONValue = [
            "activities": ["a": try KondisJSON.decoder().decode(JSONValue.self, from: card)],
            "details": .object(details),
        ]
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try KondisJSON.encoder().encode(file).write(to: url)
        // Saved by a run that stopped halfway: the newer copy stays.
        let interrupted = ActivityCacheStore(url: url)
        interrupted.saveDetail(CachedDetail(detail: try detail("d50", name: "Newer"), cachedAt: 50), id: "d50")
        await interrupted.flush()

        let store = ActivityCacheStore(url: url)
        let loaded = await store.load()
        #expect(loaded.activity(id: "a")?.name == "Old")
        #expect(loaded.details.isEmpty)
        #expect(await store.detail(id: "d\(ActivityCacheStore.detailLimit + 4)")?.detail.analysis != nil)
        #expect(await store.detail(id: "d50")?.detail.name == "Newer")
        #expect(await store.detail(id: "d4") == nil)
        #expect(try detailFileCount() == ActivityCacheStore.detailLimit)
        #expect(try !String(contentsOf: url, encoding: .utf8).contains("details"))
        #expect(await ActivityCacheStore(url: url).load().activity(id: "a")?.name == "Old")
    }
}

struct FeedEventTests {
    @Test func socketURLUsesTheWebSocketScheme() throws {
        #expect(try ActivityEventProtocol.socketURL(root: "https://kondis.example", ticket: "t 1").absoluteString
            == "wss://kondis.example/events?ticket=t%201")
        #expect(try ActivityEventProtocol.socketURL(root: "http://10.0.0.2:2293", ticket: "x").absoluteString
            == "ws://10.0.0.2:2293/events?ticket=x")
    }

    @Test func subscribeMessageIsJSON() throws {
        let text = ActivityEventProtocol.subscribeMessage(activityId: "a\"1")
        let value = try KondisJSON.decoder().decode(JSONValue.self, from: Data(text.utf8))
        #expect(value["type"]?.stringValue == "activity.subscribe")
        #expect(value["activityId"]?.stringValue == "a\"1")
    }

    @Test func parsesActivityEvents() {
        #expect(ActivityEventProtocol.parse(#"{"type":"connected"}"#) == .connected)
        #expect(ActivityEventProtocol.parse(#"{"type":"activity.like.updated","activity":{"id":"a1","likeCount":3}}"#)
            == RealtimeActivityEvent(type: "activity.like.updated", activityId: "a1", likeCount: 3))
        #expect(ActivityEventProtocol.parse(#"{"type":"activity.updated","activity":{"id":"a1","likeCount":3}}"#)
            == RealtimeActivityEvent(type: "activity.updated", activityId: "a1"))
        #expect(ActivityEventProtocol.parse(#"{"type":"activity.comment.deleted","activity":{"id":"a1"},"commentId":"c"}"#)?
            .activityId == "a1")
        #expect(ActivityEventProtocol.parse(#"{"type":"activity.created","activity":{"id":"a1"}}"#) == nil)
        #expect(ActivityEventProtocol.parse(#"{"type":"activity.updated"}"#) == nil)
        #expect(ActivityEventProtocol.parse("not json") == nil)
        #expect(ActivityEventProtocol.parse("[1]") == nil)
    }

    @Test func parsesStrengthEvents() {
        #expect(ActivityEventProtocol.parse(
            #"{"type":"strength-workout.updated","userId":"u","workout":{"id":"w1","status":"finished","revision":7}}"#
        ) == RealtimeActivityEvent(type: "strength-workout.updated", activityId: "w1", revision: 7, status: "finished"))
        #expect(ActivityEventProtocol.parse(
            #"{"type":"live-strength.updated","live":{"id":"l","progress":{"workoutId":"w2"}}}"#
        ) == RealtimeActivityEvent(type: "live-strength.updated", activityId: "w2"))
        #expect(ActivityEventProtocol.parse(#"{"type":"live-strength.updated","live":{}}"#) == nil)
    }

    private func liveEvent(_ id: String, _ status: String, setsDone: Int = 0) throws -> RealtimeActivityEvent {
        try #require(ActivityEventProtocol.parse(#"""
        {"type":"live-strength.updated","userId":"u","live":{"id":"\#(id)","status":"\#(status)",
          "startedAt":"2026-12-07T10:00:00.000Z","activityId":null,"progress":{"workoutId":"w-\#(id)",
          "workoutName":"Legs","pausedSeconds":0,"pausedAt":null,"setsDone":\#(setsDone),"setsPlanned":9,"volumeKg":500,
          "lastSet":{"exerciseName":"Squat","weightKg":100,"enteredUnit":"kg","reps":5,"kind":"working"},
          "exercises":[{"exerciseName":"Squat","marks":["done","todo"]}],"records":[]}}}
        """#))
    }

    private func liveWorkout(_ id: String) -> StrengthLiveActivity {
        StrengthLiveActivity(
            id: id,
            startedAt: "2026-12-07T10:00:00.000Z",
            status: "recording",
            athlete: SocialUser(id: "u", firstName: "Ada", lastName: "Lovelace"),
            strength: StrengthLiveProgress(workoutId: "w-\(id)", workoutName: "Legs", setsDone: 0, setsPlanned: 9)
        )
    }

    @Test func liveCardsFollowTheirEvents() throws {
        var list = LiveStrengthList()
        #expect(list.replace(with: [liveWorkout("a"), liveWorkout("b")]) == .nothing)

        // A set changes the card, which keeps whose workout it is, and asks the server for nothing.
        #expect(try list.apply(liveEvent("a", "recording", setsDone: 3)) == .nothing)
        #expect(list.workouts.map(\.id) == ["a", "b"])
        #expect(list.workouts.first?.strength?.setsDone == 3)
        #expect(list.workouts.first?.strength?.exercises.first?.marks == ["done", "todo"])
        #expect(list.workouts.first?.strength?.lastSet?.reps == 5)
        #expect(list.workouts.first?.athlete?.firstName == "Ada")
        #expect(try list.apply(liveEvent("b", "paused")) == .nothing)
        #expect(list.workouts.last?.status == "paused")

        // One that started since, and an event that could not be read, need the list again.
        #expect(try list.apply(liveEvent("c", "recording")) == .live)
        #expect(list.apply(RealtimeActivityEvent(type: "live-strength.updated", activityId: "w-a")) == .live)
        #expect(list.workouts.count == 2)

        // Only a finished workout is news for the feed, also one that had no card.
        #expect(try list.apply(liveEvent("b", "discarded")) == .nothing)
        #expect(try list.apply(liveEvent("a", "ended")) == .activities)
        #expect(list.workouts.isEmpty)
        #expect(try list.apply(liveEvent("c", "ended")) == .activities)
    }

    @Test func liveWorkoutsFinishedWhileOfflineReloadTheFeed() {
        var list = LiveStrengthList()
        #expect(list.replace(with: []) == .nothing)
        #expect(list.replace(with: [liveWorkout("a")]) == .nothing)
        #expect(list.replace(with: [liveWorkout("a"), liveWorkout("b")]) == .nothing)
        #expect(list.replace(with: [liveWorkout("b")]) == .activities)
        // A live run has no strength progress and no card here.
        #expect(list.replace(with: [
            liveWorkout("b"), StrengthLiveActivity(id: "run", startedAt: "2026-12-07T10:00:00Z", status: "recording"),
        ]) == .nothing)
        #expect(list.workouts.map(\.id) == ["b"])
    }

    @Test func observersGetTheirOwnEvents() {
        let like = RealtimeActivityEvent(type: "activity.like.updated", activityId: "a1")
        let strength = RealtimeActivityEvent(type: "live-strength.updated", activityId: "w1")
        #expect(ActivityEventProtocol.accepts(.connected, activityId: nil))
        #expect(ActivityEventProtocol.accepts(.connected, activityId: "a1"))
        #expect(ActivityEventProtocol.accepts(strength, activityId: nil))
        #expect(!ActivityEventProtocol.accepts(like, activityId: nil))
        #expect(ActivityEventProtocol.accepts(like, activityId: "a1"))
        #expect(!ActivityEventProtocol.accepts(like, activityId: "a2"))
        #expect(!ActivityEventProtocol.accepts(strength, activityId: "w1"))
    }
}

struct ImageBoxTests {
    @Test func roundsUpSoCloseLayoutsShareAnImage() throws {
        let box = try #require(ImageBox(width: 130, height: 170, scale: 3))
        #expect(box.width == 512 && box.height == 512)
        #expect(box == ImageBox(width: 128.33, height: 170, scale: 3))
        #expect(ImageBox(width: 128, height: 1, scale: 1)?.width == 128)
        #expect(ImageBox(width: 0, height: 170, scale: 3) == nil)
    }

    @Test func decodesEnoughToFillTheBox() throws {
        let box = try #require(ImageBox(width: 130, height: 170, scale: 3))
        // Landscape and portrait: the shorter side must cover 512 pixels.
        #expect(box.longerSide(ofImageWidth: 1440, height: 1080) == 683)
        #expect(box.longerSide(ofImageWidth: 1080, height: 1440) == 683)
        // An image smaller than the box is not enlarged.
        #expect(box.longerSide(ofImageWidth: 250, height: 180) == 250)
        #expect(box.longerSide(ofImageWidth: 0, height: 0) == 512)
    }
}

struct FeedRoutePreviewTests {
    @Test func dropsUnusablePointsAndClamps() {
        let geometry = RoutePreviewGeometry(
            track: Track(coordinates: [[18, 59], [.nan, 1], [200, 89], [1]]),
            currentLocation: [18.5, 59.5]
        )
        #expect(geometry.route == [
            RoutePreviewPoint(longitude: 18, latitude: 59),
            RoutePreviewPoint(longitude: 180, latitude: RoutePreviewGeometry.maxLatitude),
        ])
        #expect(geometry.framedPoints.count == 3)
        let bounds = geometry.bounds
        #expect(bounds?.minLongitude == 18)
        #expect(bounds?.maxLongitude == 180)
        #expect(RoutePreviewGeometry(track: Track(coordinates: [])).isEmpty)
    }

    @Test func downsamplesEvenlyKeepingTheEnds() {
        let points = Array(0 ..< 1000)
        let thinned = downsampleRoutePoints(points, maxPoints: 600)
        #expect(thinned.count == 600)
        #expect(thinned.first == 0)
        #expect(thinned.last == 999)
        #expect(downsampleRoutePoints([1, 2, 3], maxPoints: 600) == [1, 2, 3])
    }

    @Test func cacheKeyFollowsTheRoute() {
        let one = RoutePreviewGeometry(track: Track(coordinates: [[18, 59], [18.1, 59.1]]))
        let same = RoutePreviewGeometry(track: Track(coordinates: [[18, 59, 12], [18.1, 59.1, 13]]))
        let other = RoutePreviewGeometry(track: Track(coordinates: [[18, 59], [18.2, 59.1]]))
        #expect(one.cacheKey == same.cacheKey)
        #expect(one.cacheKey != other.cacheKey)
    }
}

struct FeedPeopleTests {
    @Test func actionsChangeTheRelation() {
        #expect(FollowAction.follow.applied(to: SocialRelation()).outgoingRequest)
        #expect(!FollowAction.cancelRequest.applied(to: SocialRelation(outgoingRequest: true)).outgoingRequest)
        #expect(!FollowAction.unfollow.applied(to: SocialRelation(following: true)).following)
    }

    @Test func statusLines() {
        #expect(SocialRelation().statusKey == nil)
        #expect(SocialRelation(following: true).statusKey == "following")
        #expect(SocialRelation(outgoingRequest: true).statusKey == "request_pending")
        #expect(SocialRelation(following: true, blockedByViewer: true).statusKey == "you_blocked_this_person")
        #expect(peopleQuery("  ada ") == "ada")
        #expect(peopleQuery(String(repeating: "a", count: 300)).count == 200)
    }

    @Test func actionErrorsCarryAReason() {
        let error = HTTPError(status: 500).toActionError("could_not_load_people")
        #expect(error == ActionError(key: "could_not_load_people", reason: "HTTP 500"))
    }
}
