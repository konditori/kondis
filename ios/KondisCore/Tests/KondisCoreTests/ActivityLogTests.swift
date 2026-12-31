import Foundation
import Testing
@testable import KondisCore

/// The log of the You tab as pages are added and as its start is loaded again.
struct ActivityLogTests {
    private let stockholm = TimeZone(identifier: "Europe/Stockholm")!
    private let auckland = TimeZone(identifier: "Pacific/Auckland")!

    /// Number 100 is the newest; each is a day older than the one after it.
    private func activity(_ number: Int, name: String? = nil, day: Int? = nil) -> Activity {
        let start = Date(timeIntervalSince1970: 1_790_000_000 + Double(day ?? number) * 86400)
        return Activity(
            id: "run-\(number)", sport: "run", name: name,
            startedAt: KondisDate.string(from: start), timezoneOffsetMinutes: 60
        )
    }

    private func page(_ numbers: some Sequence<Int>, next: String? = "next") -> ActivityPage {
        ActivityPage(activities: numbers.map { activity($0) }, nextCursor: next)
    }

    private func numbers(_ log: ActivityLog) -> [Int] { log.activities.compactMap { Int($0.id.dropFirst(4)) } }

    /// 100 down to 81.
    private var log: ActivityLog {
        var log = ActivityLog(page((91 ... 100).reversed(), next: "after 91"))
        log.append(page((81 ... 90).reversed(), next: "after 81"))
        return log
    }

    @Test func nothingNewChangesNothing() {
        #expect(log.refreshed(with: page((91 ... 100).reversed(), next: "after 91")) == log)
    }

    @Test func whatIsNewComesOnTopAndTheRestStays() {
        let refreshed = log.refreshed(with: page((93 ... 102).reversed()))
        #expect(numbers(refreshed) == Array((81 ... 102).reversed()))
        #expect(refreshed.nextCursor == "after 81")
    }

    @Test func aDeletedOneGoesAndAChangedOneChanges() {
        var start = page([100, 99, 98, 96, 95, 94, 93, 92, 91, 90])
        start.activities[1].name = "Renamed"
        let refreshed = log.refreshed(with: start)
        #expect(numbers(refreshed) == [100, 99, 98] + Array((81 ... 96).reversed()))
        #expect(refreshed.activities[1].name == "Renamed")
        #expect(refreshed.months.flatMap(\.activities) == refreshed.activities)
    }

    @Test func anotherDateMovesAnActivityToAnotherMonth() throws {
        // From the second page to the top, two months later.
        var start = page((92 ... 100).reversed())
        start.activities.insert(activity(85, day: 160), at: 0)
        let refreshed = log.refreshed(with: start)
        #expect(numbers(refreshed) == [85] + Array((86 ... 100).reversed()) + [84, 83, 82, 81])
        let first = try #require(refreshed.months.first)
        #expect(first.activities.map(\.id) == ["run-85"])
        #expect(refreshed.months == groupedAnew(refreshed.activities, .current))
    }

    @Test func aShorterLogTakesThePageAndItsCursor() {
        let short = ActivityLog(page([100, 99, 98], next: "after 98"))
        let refreshed = short.refreshed(with: page([100, 98, 97], next: "after 97"))
        #expect(numbers(refreshed) == [100, 98, 97])
        #expect(refreshed.nextCursor == "after 97")

        #expect(numbers(log.refreshed(with: page([100, 99], next: nil))) == [100, 99], "The rest was deleted")
        #expect(log.refreshed(with: page([], next: nil)).activities.isEmpty)
        #expect(numbers(ActivityLog().refreshed(with: page([100, 99]))) == [100, 99])
    }

    /// Somebody reads further down, where rows that come in above would move what is on the screen.
    @Test func newOnesCanWait() {
        let start = page([102, 101] + Array((94 ... 100).filter { $0 != 97 }.reversed()))
        let waiting = log.refreshed(with: start, addingNew: false)
        #expect(numbers(waiting) == (81 ... 100).filter { $0 != 97 }.reversed(), "The deleted one goes at once")
        #expect(waiting.nextCursor == "after 81")
        #expect(numbers(waiting.refreshed(with: start)) == (81 ... 102).filter { $0 != 97 }.reversed())

        // The page may reach further than the log. What it has past the end is not new, and the next page starts after it.
        let short = ActivityLog(page([100, 99, 98], next: "after 98"))
        let further = short.refreshed(with: page([101, 100, 97], next: "after 97"), addingNew: false)
        #expect(numbers(further) == [100, 97])
        #expect(further.nextCursor == "after 97")
    }

    @Test func moreNewOnesThanAPageHoldsNeedMore() {
        #expect(log.needsMore(after: page((111 ... 120).reversed()), totals: nil, shown: [:]))
        #expect(!log.needsMore(after: page((100 ... 120).reversed()), totals: nil, shown: [:]))
        #expect(!log.needsMore(after: page((111 ... 120).reversed(), next: nil), totals: nil, shown: [:]))
        #expect(!ActivityLog().needsMore(after: page([100, 99]), totals: nil, shown: [:]))
    }

    /// A device in another zone than before has other months for what was saved without an offset.
    @Test func anotherTimeZoneGroupsAllAgain() {
        func late(_ number: Int) -> Activity {
            // 20:00 UTC on the last day of a month: already the first of the next in Auckland.
            let start = String(format: "2026-%02d-30T20:00:00.000Z", number)
            return Activity(id: "run-\(number)", sport: "run", startedAt: start)
        }
        let first = ActivityPage(activities: [late(11), late(9)], nextCursor: "after 9")
        let second = ActivityPage(activities: [late(6), late(4)], nextCursor: "after 4")
        var log = ActivityLog(first, zone: stockholm)
        #expect(log.months.map(\.month.month) == [11, 9])
        #expect(log.refreshed(with: first, zone: auckland).months.map(\.month.month) == [12, 10])
        log.append(second, zone: auckland)
        #expect(log.months.map(\.month.month) == [12, 10, 7, 5])
        #expect(log.refreshed(with: first, zone: stockholm).months.map(\.month.month) == [11, 9, 6, 4])
    }

    // MARK: Against a server that changes at random

    @Test(arguments: 0 ..< 8) func addingPagesGroupsAsGroupingAllDoes(seed: UInt64) {
        var random = SeededRandom(seed: seed)
        let zones = ["UTC", "Europe/Stockholm", "Pacific/Auckland", "America/St_Johns"].map { TimeZone(identifier: $0)! }
        let zone = zones[Int(seed) % zones.count]
        let server = PagingServer(count: 80, random: &random)
        var log = ActivityLog(server.page(after: nil, limit: 20), zone: zone)
        while let cursor = log.nextCursor {
            log.append(server.page(after: cursor, limit: .random(in: 1 ... 30, using: &random)), zone: zone)
            #expect(log.months == groupedAnew(log.activities, zone))
        }
        #expect(log.activities == server.activities)
    }

    /// Visits with one change in between, somewhere in the log, and now and then many new ones or the next page.
    @Test(arguments: 0 ..< 12) func everyVisitShowsWhatTheServerHas(seed: UInt64) {
        var random = SeededRandom(seed: seed)
        let limit = 5
        var server = PagingServer(count: 40, random: &random)
        var log = ActivityLog(server.page(after: nil, limit: limit), zone: stockholm)
        var shown = server.totals(stockholm)
        var pages = 0
        for visit in 0 ..< 25 {
            if Bool.random(using: &random), let cursor = log.nextCursor {
                log.append(server.page(after: cursor, limit: limit), zone: stockholm)
            }
            server.change(&random)
            let atStart = Bool.random(using: &random)
            let totals = server.totals(stockholm)
            var start = server.page(after: nil, limit: limit)
            pages += 1
            while let cursor = start.nextCursor, log.needsMore(after: start, totals: totals, shown: shown, zone: stockholm) {
                let next = server.page(after: cursor, limit: limit)
                start = ActivityPage(activities: start.activities + next.activities, nextCursor: next.nextCursor)
                pages += 1
            }
            shown = totals
            let before = Set(log.activities.map(\.id))
            if !atStart {
                let waiting = log.refreshed(with: start, addingNew: false, zone: stockholm)
                let last = log.activities.last?.id
                let new = waiting.activities.filter { !before.contains($0.id) }
                #expect(new.isEmpty || !waiting.activities.contains { $0.id == last } || waiting.activities.last?.id != last)
                #expect(waiting.months == groupedAnew(waiting.activities, stockholm))
                log = waiting
            }
            log = log.refreshed(with: start, zone: stockholm)
            #expect(log.activities == Array(server.activities.prefix(log.activities.count)), "visit \(visit)")
            #expect((log.nextCursor == nil) == (log.activities.count == server.activities.count))
            #expect(log.months == groupedAnew(log.activities, stockholm))
        }
        #expect(pages < 25 * 8)
    }
}

/// How the log was grouped before it kept its months: all of it again.
private func groupedAnew(_ activities: [Activity], _ zone: TimeZone) -> [LogMonth] {
    var order: [YearMonth] = []
    var months: [YearMonth: [Activity]] = [:]
    for activity in activities {
        guard let month = activity.localStart(fallbackZone: zone)?.yearMonth else { continue }
        if months[month] == nil { order.append(month) }
        months[month, default: []].append(activity)
    }
    return order.map { LogMonth(month: $0, activities: months[$0] ?? []) }
}

/// The same numbers on every run.
private struct SeededRandom: RandomNumberGenerator {
    private var state: UInt64

    init(seed: UInt64) { state = seed }

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

/// Pages through activities as the server does: by start and id, from a cursor that names the last one before.
private struct PagingServer {
    private(set) var activities: [Activity] = []
    private var lastId = 0
    /// Where new activities start, in hours.
    private var now = 0

    init(count: Int, random: inout SeededRandom) {
        for _ in 0 ..< count { add(&random) }
        sort()
    }

    /// Mostly one after another, and close to the borders of a month more often than by chance.
    private mutating func add(_ random: inout SeededRandom) {
        now += .random(in: 1 ... 90, using: &random)
        lastId += 1
        activities.append(Activity(
            id: String(format: "%016llx-%d", random.next(), lastId), sport: "run", startedAt: start(&random),
            timezoneOffsetMinutes: [nil, 60, 120, -240, 330, 780].randomElement(using: &random)!
        ))
    }

    private func start(_ random: inout SeededRandom) -> String {
        if Int.random(in: 0 ..< 4, using: &random) == 0 {
            // A few hours around midnight on the first of a month. Two may start at once.
            let month = 1 + (now / 720) % 12, year = 2024 + now / 8640
            return String(format: "%04d-%02d-01T%02d:00:00.000Z", year, month, Int.random(in: 0 ... 12, using: &random))
        }
        return KondisDate.string(from: Date(timeIntervalSince1970: 1_704_067_200 + Double(now) * 3600))
    }

    private mutating func sort() {
        activities.sort { ($0.startedAt, $0.id) > ($1.startedAt, $1.id) }
    }

    func page(after cursor: String?, limit: Int) -> ActivityPage {
        let rest = activities.drop { activity in cursor.map { $0 <= "\(activity.startedAt) \(activity.id)" } ?? false }
        let page = Array(rest.prefix(limit))
        let more = rest.count > limit
        return ActivityPage(
            activities: page,
            nextCursor: more ? page.last.map { "\($0.startedAt) \($0.id)" } : nil,
            total: activities.count
        )
    }

    func totals(_ zone: TimeZone) -> [YearMonth: MonthTotals] {
        groupedAnew(activities, zone).reduce(into: [:]) { totals, month in
            totals[month.month] = MonthTotals(count: month.activities.count, distance: 0, movingTime: 0, volumeKg: 0)
        }
    }

    /// One change that the start of the log or a month's count tells of.
    mutating func change(_ random: inout SeededRandom) {
        let index = Int.random(in: 0 ..< activities.count, using: &random)
        switch Int.random(in: 0 ..< 6, using: &random) {
        case 0: add(&random)
        case 1: for _ in 0 ..< 8 { add(&random) }
        case 2: activities.remove(at: index)
        case 3: activities[index % 5].name = "Renamed \(random.next())"
        case 4:
            // At least a month away.
            let start = KondisDate.parse(activities[index].startedAt)!
            let days = Double.random(in: 40 ... 300, using: &random) * (Bool.random(using: &random) ? 1 : -1)
            activities[index].startedAt = KondisDate.string(from: start.addingTimeInterval(days * 86400))
        default: break
        }
        sort()
    }
}
