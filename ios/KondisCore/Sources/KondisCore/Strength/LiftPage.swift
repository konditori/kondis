import Foundation

/// A lift as the best-efforts screen shows it. Reading the dates is most of the work, so it is done once, when the lift
/// is loaded, and not each time the screen is drawn.
public struct LiftPage: Hashable, Sendable {
    public let detail: ExerciseDetail
    /// The newest estimated max on record.
    public let latestE1rm: E1rmPoint?
    private let weights: [StrengthChartPoint]
    private let estimates: [StrengthChartPoint]

    public init(_ detail: ExerciseDetail) {
        // A workout's session and its estimated max have the same start.
        var dates: [String: Date] = [:]
        for start in detail.sessions.map(\.startedAt) + detail.e1rmSeries.map(\.startedAt) where dates[start] == nil {
            dates[start] = KondisDate.parse(start)
        }
        self.detail = detail
        latestE1rm = KondisCore.latestE1rm(detail) { dates[$0] }
        weights = strengthProgress(detail, byWeight: true) { dates[$0] }
        estimates = strengthProgress(detail, byWeight: false) { dates[$0] }
    }

    /// What `strengthProgress` gives for the lift.
    public func progress(byWeight: Bool) -> [StrengthChartPoint] { byWeight ? weights : estimates }
}
