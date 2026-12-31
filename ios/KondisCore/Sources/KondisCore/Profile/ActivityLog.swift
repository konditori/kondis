import Foundation

/// A person's activities, newest first, as far as they are loaded: page after page from the start.
public struct ActivityLog: Hashable, Sendable {
    public private(set) var activities: [Activity]
    /// The same activities by local month.
    public private(set) var months: [LogMonth]
    /// Where the page after these starts, or nil when they are all there are.
    public private(set) var nextCursor: String?
    /// The zone in which [months] has the activities that were saved without an offset.
    private var zone: TimeZone

    /// The log from its start: the first page, or the first few as one.
    public init(_ start: ActivityPage = ActivityPage(activities: []), zone: TimeZone = .current) {
        activities = start.activities
        months = groupByLocalMonth(start.activities, fallbackZone: zone)
        nextCursor = start.nextCursor
        self.zone = zone
    }

    /// Adds the page after these.
    public mutating func append(_ page: ActivityPage, zone: TimeZone = .current) {
        let all = appendingNewActivities(activities, page.activities)
        if zone == self.zone {
            months.append(Array(all[activities.count...])) { $0.localStart(fallbackZone: zone)?.yearMonth }
        } else {
            months = groupByLocalMonth(all, fallbackZone: zone)
            self.zone = zone
        }
        activities = all
        nextCursor = page.nextCursor
    }

    /// The log after its start was loaded again. As far as [start] reaches it counts, so what is new, changed, deleted
    /// or moved to another date there is right; the activities after it stay as they were loaded.
    ///
    /// With [addingNew] false, new activities do not come in between those that are here.
    public func refreshed(with start: ActivityPage, addingNew: Bool = true, zone: TimeZone = .current) -> ActivityLog {
        let kept = activities[end(of: start)...]
        // Nothing changed, which is so on most visits.
        if zone == self.zone, kept.startIndex == start.activities.count,
           !kept.isEmpty || nextCursor == start.nextCursor,
           activities[..<kept.startIndex].elementsEqual(start.activities) { return self }

        var known: [String: (month: YearMonth, activity: Activity)] = [:]
        for month in months {
            for activity in month.activities { known[activity.id] = (month.month, activity) }
        }
        var fresh = start.activities
        if !addingNew, let last = activities.last.map(LogPlace.init) {
            let ids = Set(activities.map(\.id))
            // The next page starts after [start], so nothing of what is there past the end may be left out.
            fresh.removeAll { !ids.contains($0.id) && LogPlace($0) < last }
        }
        var log = ActivityLog(zone: zone)
        // An activity that moved up is in both.
        log.activities = appendingNewActivities(fresh, Array(kept))
        log.nextCursor = kept.isEmpty ? start.nextCursor : nextCursor
        log.months.append(log.activities) { activity in
            if zone == self.zone, let (month, before) = known[activity.id], before.startedAt == activity.startedAt,
               before.timezoneOffsetMinutes == activity.timezoneOffsetMinutes { return month }
            return activity.localStart(fallbackZone: zone)?.yearMonth
        }
        return log
    }

    /// Whether the page after [start] is needed too before the log can be [refreshed] with it: there are more new
    /// activities than it holds, or by the server's [totals] something changed further down, as when an old activity
    /// was deleted or got another date. [shown] are the totals the log had until now, if any.
    public func needsMore(
        after start: ActivityPage,
        totals: [YearMonth: MonthTotals]?,
        shown: [YearMonth: MonthTotals],
        zone: TimeZone = .current
    ) -> Bool {
        let reach = end(of: start)
        guard start.nextCursor != nil, reach < activities.count, let last = start.activities.last else { return false }
        if reach == 0 { return true }
        guard let totals, let reached = last.latestMonthFollowing else { return false }
        let log = refreshed(with: start, zone: zone)
        var loaded: [YearMonth: Int] = [:]
        for month in log.months { loaded[month.month] = month.activities.count }
        // The log may have only a part of the months up to this one.
        let partial = log.nextCursor == nil ? nil : log.activities.last?.latestMonthFollowing
        let oldest = log.nextCursor == nil ? nil : loaded.keys.min()
        return Set(totals.keys).union(loaded.keys).contains { month in
            if month > reached { return false }
            if let oldest, month < oldest { return false }
            guard let partial, month <= partial else { return totals[month]?.count ?? 0 != loaded[month] ?? 0 }
            return !shown.isEmpty && totals[month]?.count != shown[month]?.count
        }
    }

    /// The index of the first activity that comes after all of [start].
    private func end(of start: ActivityPage) -> Int {
        guard start.nextCursor != nil, let last = start.activities.last.map(LogPlace.init) else { return activities.count }
        return activities.firstIndex { LogPlace($0) > last } ?? activities.count
    }
}

extension Activity {
    /// The latest month that an activity after this one in the log can be in, on whatever clock it was saved.
    fileprivate var latestMonthFollowing: YearMonth? {
        var eastmost = self
        eastmost.timezoneOffsetMinutes = 14 * 60
        return eastmost.localStart()?.yearMonth
    }
}

/// Where an activity stands in the log. The server sorts by start and then by id, the last one first.
private struct LogPlace: Comparable {
    let start: Date
    let id: String

    init(_ activity: Activity) {
        start = KondisDate.parse(activity.startedAt) ?? .distantPast
        id = activity.id
    }

    static func < (lhs: LogPlace, rhs: LogPlace) -> Bool { (rhs.start, rhs.id) < (lhs.start, lhs.id) }
}
