import Foundation

/// One row of `GET people/{id}/activities/totals`: a local month and sport.
public struct ActivityMonthTotal: Codable, Hashable, Sendable {
    public var month: String
    public var sport: String
    public var count: Int
    public var distance: Double
    public var movingTime: Int64
    public var volumeKg: Double

    public init(month: String, sport: String, count: Int, distance: Double, movingTime: Int64, volumeKg: Double) {
        self.month = month
        self.sport = sport
        self.count = count
        self.distance = distance
        self.movingTime = movingTime
        self.volumeKg = volumeKg
    }
}

public struct ActivityTotals: Codable, Hashable, Sendable {
    public var months: [ActivityMonthTotal]

    public init(months: [ActivityMonthTotal] = []) { self.months = months }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        months = try c.decode(.months, or: [])
    }

    /// Sums the rows (one per month and sport) into one per month.
    public func byMonth() -> [YearMonth: MonthTotals] {
        var result: [YearMonth: MonthTotals] = [:]
        for row in months {
            guard let month = YearMonth(parsing: row.month) else { continue }
            let current = result[month] ?? MonthTotals(count: 0, distance: 0, movingTime: 0, volumeKg: 0)
            result[month] = MonthTotals(
                count: current.count + row.count,
                distance: current.distance + row.distance,
                movingTime: current.movingTime + row.movingTime,
                volumeKg: current.volumeKg + row.volumeKg
            )
        }
        return result
    }
}

/// A best effort on the profile's records row: seconds for a time, meters for a distance.
public struct ProfileRecord: Codable, Hashable, Sendable {
    public var activityId: String
    public var activityName: String?
    public var startedAt: String
    public var value: Double
}

public struct ProfileExercise: Codable, Hashable, Sendable {
    public var id: String
    public var name: String
}

public struct ProfileLiftMark: Codable, Hashable, Sendable {
    public var value: Double
    public var weightKg: Double
    public var reps: Int
    public var workoutId: String
    public var achievedAt: String
}

public struct ProfileLift: Codable, Hashable, Sendable {
    public var exercise: ProfileExercise
    public var e1rm: ProfileLiftMark?
    public var heaviest: ProfileLiftMark?
    public var lastTrainedAt: String?
}

public struct ProfileRecords: Codable, Hashable, Sendable {
    public var run5k: ProfileRecord?
    public var longestRide: ProfileRecord?
    public var lifts: [ProfileLift]

    public init(run5k: ProfileRecord? = nil, longestRide: ProfileRecord? = nil, lifts: [ProfileLift] = []) {
        self.run5k = run5k
        self.longestRide = longestRide
        self.lifts = lifts
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        run5k = try c.decodeIfPresent(ProfileRecord.self, forKey: .run5k)
        longestRide = try c.decodeIfPresent(ProfileRecord.self, forKey: .longestRide)
        lifts = try c.decode(.lifts, or: [])
    }

    /// The lifts the records row shows: the two with the best e1RM.
    public var topLifts: [ProfileLift] { Array(lifts.filter { $0.e1rm != nil }.prefix(2)) }

    public var isEmpty: Bool { run5k == nil && longestRide == nil && topLifts.isEmpty }
}

/// A month's totals across sports, for the log's month header.
public struct MonthTotals: Hashable, Sendable {
    public var count: Int
    public var distance: Double
    public var movingTime: Int64
    public var volumeKg: Double

    public init(count: Int, distance: Double, movingTime: Int64, volumeKg: Double) {
        self.count = count
        self.distance = distance
        self.movingTime = movingTime
        self.volumeKg = volumeKg
    }
}

/// A calendar month, as the totals endpoint names it ("2026-03").
public struct YearMonth: Hashable, Comparable, Sendable, CustomStringConvertible {
    public var year: Int
    public var month: Int

    public init(year: Int, month: Int) {
        self.year = year
        self.month = month
    }

    public init?(parsing value: String) {
        let parts = value.split(separator: "-")
        guard parts.count == 2, parts[0].count == 4, parts[1].count == 2,
              let year = Int(parts[0]), let month = Int(parts[1]), (1 ... 12).contains(month)
        else { return nil }
        self.init(year: year, month: month)
    }

    public init(_ components: DateComponents) {
        self.init(year: components.year ?? 0, month: components.month ?? 1)
    }

    public var description: String { String(format: "%04d-%02d", year, month) }

    public static func < (lhs: YearMonth, rhs: YearMonth) -> Bool {
        (lhs.year, lhs.month) < (rhs.year, rhs.month)
    }

    /// The first day of the month at midnight in [timeZone], for formatting the month's name.
    public func firstDay(in timeZone: TimeZone = .current) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.date(from: DateComponents(year: year, month: month, day: 1)) ?? Date(timeIntervalSince1970: 0)
    }
}

/// A wall-clock date and time without a zone, like java.time.LocalDateTime.
public struct LocalDateTime: Hashable, Sendable {
    public var year: Int
    public var month: Int
    public var day: Int
    public var hour: Int
    public var minute: Int
    public var second: Int

    public var yearMonth: YearMonth { YearMonth(year: year, month: month) }
}

extension Activity {
    /// When the activity started on the athlete's own clock: its start shifted by the offset it was saved with,
    /// or in [fallbackZone] when it has none. A run on the evening of 31 March is March, though it was April in UTC.
    public func localStart(fallbackZone: TimeZone = .current) -> LocalDateTime? {
        guard let instant = KondisDate.parse(startedAt) else { return nil }
        let zone = timezoneOffsetMinutes.flatMap { TimeZone(secondsFromGMT: $0 * 60) } ?? fallbackZone
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: instant)
        return LocalDateTime(
            year: c.year ?? 0, month: c.month ?? 1, day: c.day ?? 1,
            hour: c.hour ?? 0, minute: c.minute ?? 0, second: c.second ?? 0
        )
    }
}

/// A month of the log with its activities in the order they were loaded, newest first.
public struct LogMonth: Hashable, Sendable {
    public var month: YearMonth
    public var activities: [Activity]
}

/// Groups activities by their local month. Months keep the order they first appear in, so newest first.
public func groupByLocalMonth(_ activities: [Activity], fallbackZone: TimeZone = .current) -> [LogMonth] {
    var months: [LogMonth] = []
    months.append(activities) { $0.localStart(fallbackZone: fallbackZone)?.yearMonth }
    return months
}

extension [LogMonth] {
    /// Adds the activities that follow those already here, without grouping these again. One without a [month] is
    /// left out.
    mutating func append(_ activities: [Activity], month: (Activity) -> YearMonth?) {
        var places = Dictionary(uniqueKeysWithValues: enumerated().map { ($1.month, $0) })
        for activity in activities {
            guard let month = month(activity) else { continue }
            if let place = places[month] {
                self[place].activities.append(activity)
            } else {
                places[month] = count
                append(LogMonth(month: month, activities: [activity]))
            }
        }
    }
}
