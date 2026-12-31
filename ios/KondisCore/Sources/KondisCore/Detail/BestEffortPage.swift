import Foundation

/// A best-effort history as its screen shows it. Reading the dates is most of the work, so it is done once, when the
/// history is loaded, and not each time the screen is drawn.
public struct BestEffortPage: Hashable, Sendable {
    public let history: BestEffortHistory
    /// The all-time podium, best first.
    public let podium: [BestEffortHistoryEffort]
    /// The efforts by year, newest first.
    public let years: [BestEffortYear]
    /// What the chart draws, oldest first.
    public let points: [ProgressPoint]
    /// The activities of [points].
    public let charted: [String]
    /// When the efforts started, by their `startedAt`.
    private let dates: [String: Date]

    public init(_ history: BestEffortHistory) {
        var dates: [String: Date] = [:]
        for effort in history.efforts where dates[effort.startedAt] == nil {
            dates[effort.startedAt] = KondisDate.parse(effort.startedAt)
        }
        self.history = history
        self.dates = dates
        podium = BestEffortText.podium(history.efforts)
        years = BestEffortText.years(history.efforts) { dates[$0.startedAt] }
        points = ProgressChartMath.points(history.efforts) { dates[$0.startedAt] }
        charted = ProgressChartMath.charted(history.efforts) { dates[$0.startedAt] }.map(\.activityId)
    }

    /// The day of [effort] written from [template], as `formatDate` writes its `startedAt`.
    public func day(
        _ effort: BestEffortHistoryEffort,
        template: String,
        locale: Locale = .current,
        timeZone: TimeZone = .current
    ) -> String {
        guard let date = dates[effort.startedAt] else { return effort.startedAt }
        return formatDate(date, template: template, locale: locale, timeZone: timeZone)
    }
}
