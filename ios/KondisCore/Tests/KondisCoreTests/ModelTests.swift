import Foundation
import Testing
@testable import KondisCore

struct ModelTests {
    private func decode<T: Decodable>(_: T.Type, _ json: String) throws -> T {
        try KondisJSON.decoder().decode(T.self, from: Data(json.utf8))
    }

    @Test func activityDecodesWithDefaultsAndIgnoresUnknownFields() throws {
        let activity = try decode(Activity.self, """
        {"id":"a1","sport":"run","name":null,"description":null,"excludeFromRankings":false,
         "startedAt":"2026-03-31T20:00:00Z","timezoneOffsetMinutes":120,"metrics":null,
         "createdAt":"x","updatedAt":"y","somethingNew":42}
        """)
        #expect(activity.tags.isEmpty)
        #expect(activity.images.isEmpty)
        #expect(activity.likeCount == 0)
        #expect(activity.displayName == "Run")
    }

    @Test func activityLocationDecodesAndIsNilWhenMissingOrNull() throws {
        let located = try decode(Activity.self, """
        {"id":"a1","sport":"weight_training","startedAt":"2026-03-31T20:00:00Z",
         "location":{"latitude":57.7089,"longitude":11.9746}}
        """)
        #expect(located.location == GeoPoint(latitude: 57.7089, longitude: 11.9746))
        // An older server leaves the field out; a strength workout sent before it had one says null.
        let missing = try decode(Activity.self, #"{"id":"a2","sport":"run","startedAt":"2026-03-31T20:00:00Z"}"#)
        #expect(missing.location == nil)
        let null = try decode(Activity.self, #"{"id":"a3","sport":"run","startedAt":"2026-03-31T20:00:00Z","location":null}"#)
        #expect(null.location == nil)
    }

    @Test func activityDetailKeepsItsLocationOnTheCard() throws {
        let detail = try decode(ActivityDetail.self, """
        {"id":"a1","sport":"weight_training","startedAt":"2026-03-31T20:00:00Z",
         "location":{"latitude":59.33,"longitude":18.07}}
        """)
        #expect(detail.location == GeoPoint(latitude: 59.33, longitude: 18.07))
        #expect(detail.summary().location == detail.location)
        let old = try decode(ActivityDetail.self, #"{"id":"a2","sport":"run","startedAt":"2026-03-31T20:00:00Z"}"#)
        #expect(old.location == nil)
    }

    @Test func aCachedActivityKeepsItsLocation() throws {
        let activity = Activity(
            id: "a", sport: "weight_training", startedAt: "2026-03-31T20:00:00Z",
            location: GeoPoint(latitude: 57.7, longitude: 11.97)
        )
        let data = try KondisJSON.encoder().encode(activity)
        #expect(try KondisJSON.decoder().decode(Activity.self, from: data) == activity)
    }

    @Test func strengthWorkoutLocationDecodes() throws {
        let workout = try decode(StrengthWorkout.self, """
        {"id":"w","name":"Legs","status":"active","startedAt":"2026-12-07T10:00:00Z",
         "location":{"latitude":57.7,"longitude":11.97}}
        """)
        #expect(workout.location == GeoPoint(latitude: 57.7, longitude: 11.97))
        let old = try decode(StrengthWorkout.self, #"{"id":"w","name":"Legs","startedAt":"2026-12-07T10:00:00Z"}"#)
        #expect(old.location == nil)
    }

    @Test func localStartUsesTheSavedOffset() throws {
        let activity = Activity(id: "a", sport: "run", startedAt: "2026-03-31T22:30:00Z", timezoneOffsetMinutes: 120)
        let start = try #require(activity.localStart(fallbackZone: TimeZone(identifier: "UTC")!))
        #expect(start.yearMonth == YearMonth(year: 2026, month: 4))
        #expect(start.hour == 0)
    }

    @Test func groupingKeepsNewestFirst() {
        let utc = TimeZone(identifier: "UTC")!
        let months = groupByLocalMonth([
            Activity(id: "1", sport: "run", startedAt: "2026-04-02T10:00:00Z"),
            Activity(id: "2", sport: "run", startedAt: "2026-04-01T10:00:00Z"),
            Activity(id: "3", sport: "run", startedAt: "2026-03-30T10:00:00Z"),
            Activity(id: "bad", sport: "run", startedAt: "not a date"),
        ], fallbackZone: utc)
        #expect(months.map(\.month) == [YearMonth(year: 2026, month: 4), YearMonth(year: 2026, month: 3)])
        #expect(months[0].activities.map(\.id) == ["1", "2"])
    }

    @Test func totalsSumAcrossSports() {
        let totals = ActivityTotals(months: [
            ActivityMonthTotal(month: "2026-03", sport: "run", count: 2, distance: 10000, movingTime: 3000, volumeKg: 0),
            ActivityMonthTotal(month: "2026-03", sport: "strength", count: 1, distance: 0, movingTime: 1800, volumeKg: 5000),
            ActivityMonthTotal(month: "garbage", sport: "run", count: 9, distance: 0, movingTime: 0, volumeKg: 0),
        ]).byMonth()
        #expect(totals.count == 1)
        #expect(totals[YearMonth(year: 2026, month: 3)] == MonthTotals(count: 3, distance: 10000, movingTime: 4800, volumeKg: 5000))
    }

    @Test func recordsShowTheTwoBestLifts() throws {
        let records = try decode(ProfileRecords.self, """
        {"lifts":[
          {"exercise":{"id":"1","name":"Squat"},"e1rm":{"value":150,"weightKg":140,"reps":3,"workoutId":"w","achievedAt":"t"}},
          {"exercise":{"id":"2","name":"Curl"}},
          {"exercise":{"id":"3","name":"Bench"},"e1rm":{"value":100,"weightKg":90,"reps":4,"workoutId":"w","achievedAt":"t"}},
          {"exercise":{"id":"4","name":"Row"},"e1rm":{"value":90,"weightKg":80,"reps":5,"workoutId":"w","achievedAt":"t"}}
        ]}
        """)
        #expect(records.topLifts.map(\.exercise.name) == ["Squat", "Bench"])
        #expect(!records.isEmpty)
        #expect(ProfileRecords().isEmpty)
    }

    @Test func encodingLeavesNilFieldsOut() throws {
        let data = try KondisJSON.encoder().encode(ActivityUpdate(name: "Evening Run"))
        #expect(String(decoding: data, as: UTF8.self) == #"{"name":"Evening Run"}"#)
    }

    @Test func loginUserRoleDefaultsToUser() throws {
        let response = try decode(LoginResponse.self, #"{"accessToken":"t","user":{"id":"u"}}"#)
        #expect(response.user.role == "user")
    }
}
