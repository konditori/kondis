import Charts
import KondisCore
import SwiftUI

@Observable
final class MatchedRoutesModel {
    private(set) var history: MatchedRouteHistory?
    private(set) var loading = false
    private(set) var error: ActionError?
    private let app: AppModel

    init(app: AppModel = .shared) { self.app = app }

    func load(_ id: String) async {
        loading = history == nil
        error = nil
        defer { loading = false }
        do {
            history = try await app.api().matchedRoutes(id: id)
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not load matched routes", error)
            self.error = error.toActionError("could_not_load_matched_routes")
        }
    }
}

/// Every activity on the same route as this one, with how the pace or speed has moved over time, as the
/// Android client's MatchedRoutesScreen.
struct MatchedRoutesView: View {
    let id: String
    @Environment(AppModel.self) private var app
    @State private var model = MatchedRoutesModel()

    var body: some View {
        Group {
            if let history = model.history {
                list(history, stats: MatchedRouteStats(history: history))
            } else if let error = model.error {
                VStack(spacing: 12) {
                    ActionErrorText(error: error)
                    Button(tr("try_again")) { Task { await model.load(id) } }
                }
                .padding(20)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(tr("matched_routes"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load(id) }
        .accessibilityIdentifier("matched-routes")
    }

    private func list(_ history: MatchedRouteHistory, stats: MatchedRouteStats) -> some View {
        let units = app.units
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                header(stats)
                if !stats.points.isEmpty {
                    DetailSectionTitle(eyebrow: tr("progress_over_time"), title: tr(stats.cycling ? "speed" : "pace"))
                    chartPanel(stats, units: units)
                }
                DetailSectionTitle(eyebrow: tr("every_effort"), title: tr("activities_count", stats.activityCount))
                ForEach(MatchedRouteStats.listed(history)) { activity in
                    MatchedActivityRow(
                        activity: activity,
                        current: activity.id == stats.sourceActivityId,
                        stats: stats,
                        units: units
                    )
                    .padding(.horizontal, 16)
                    .padding(.vertical, 4)
                }
            }
            .padding(.bottom, 32)
        }
        .refreshable { await model.load(id) }
    }

    private func header(_ stats: MatchedRouteStats) -> some View {
        HStack(spacing: 16) {
            Image(systemName: "map")
                .font(.system(size: 30))
                .foregroundStyle(Palette.accentText)
                .frame(width: 64, height: 64)
                .background(RoundedRectangle(cornerRadius: Radius.extraLarge).fill(Palette.accentSoft))
            VStack(alignment: .leading, spacing: 2) {
                Text(tr("repeated_route")).font(KondisFont.labelMedium).foregroundStyle(Palette.accentText)
                Text(tr(stats.cycling ? "matched_rides" : "matched_runs"))
                    .font(KondisFont.headlineLarge)
                    .foregroundStyle(Palette.text)
                    .accessibilityAddTraits(.isHeader)
                Text(tr("compare_route_activities", stats.activityCount))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
            }
        }
        .padding(20)
    }

    private func chartPanel(_ stats: MatchedRouteStats, units: UnitSystem) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            MatchedRouteChart(stats: stats, units: units)
                .frame(height: 220)
            HStack(alignment: .top) {
                chartStat(tr("fastest"), stats.performance(stats.fastest, units: units), Palette.accentText)
                Spacer()
                chartStat(tr("all_time_average"), stats.performance(stats.average, units: units), Palette.text)
                Spacer()
                chartStat(tr("slowest"), stats.performance(stats.slowest, units: units), Palette.textMuted)
            }
            .padding(.top, 14)
            HStack(spacing: 16) {
                Text(tr("activities_count", stats.activityCount)).font(KondisFont.titleSmall)
                Text(tr("trending_average")).foregroundStyle(Palette.route)
                Text(tr("each_effort")).foregroundStyle(Palette.textMuted)
            }
            .font(KondisFont.bodySmall)
            .padding(.top, 18)
        }
        .padding(16)
        .kondisPanelBackground()
        .padding(.horizontal, 16)
    }

    private func chartStat(_ label: String, _ value: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(KondisFont.labelSmall).foregroundStyle(Palette.textMuted)
            Text(verbatim: value).font(KondisFont.titleSmall).foregroundStyle(color)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Each effort as a dot joined by a faint line, and the trend as a bold line. Faster is up: speed for a ride,
/// pace drawn upside down for a run.
private struct MatchedRouteChart: View {
    let stats: MatchedRouteStats
    let units: UnitSystem

    var body: some View {
        let label = tr(stats.cycling ? "speed" : "pace")
        Chart {
            ForEach(stats.points) { point in
                LineMark(
                    x: .value(tr("effort"), Double(point.index)),
                    y: .value(label, point.value),
                    series: .value("series", "efforts")
                )
                .foregroundStyle(Palette.textMuted.opacity(0.45))
                .lineStyle(StrokeStyle(lineWidth: 2))
                PointMark(x: .value(tr("effort"), Double(point.index)), y: .value(label, point.value))
                    .foregroundStyle(Palette.accentText)
                    .symbolSize(60)
            }
            ForEach(stats.points) { point in
                LineMark(
                    x: .value(tr("effort"), Double(point.index)),
                    y: .value(label, point.trend),
                    series: .value("series", "trend")
                )
                .foregroundStyle(Palette.route)
                .lineStyle(StrokeStyle(lineWidth: 4, lineCap: .round))
            }
        }
        .chartXAxis(.hidden)
        .chartXScale(domain: -0.5 ... Double(max(stats.points.count - 1, 0)) + 0.5)
        .chartYScale(domain: .automatic(includesZero: false, reversed: !stats.cycling))
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine().foregroundStyle(Palette.border)
                AxisValueLabel {
                    if let chartValue = value.as(Double.self) {
                        Text(verbatim: stats.performance(chartValue, units: units))
                    }
                }
            }
        }
        .accessibilityLabel(tr("route_performance_over_time"))
    }
}

/// One activity on the route: its pace or speed and how far that is from the route's average.
private struct MatchedActivityRow: View {
    let activity: Activity
    let current: Bool
    let stats: MatchedRouteStats
    let units: UnitSystem

    var body: some View {
        let speed = activity.metrics?.avgSpeed
        let difference = stats.difference(speed: speed)
        NavigationLink(value: Route.activity(id: activity.id)) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: formatDateTime(activity.startedAt))
                        .font(KondisFont.labelMedium)
                        .foregroundStyle(Palette.textMuted)
                    Text(verbatim: activity.displayName)
                        .font(KondisFont.titleMedium)
                        .foregroundStyle(Palette.text)
                    if current {
                        Text(tr(stats.cycling ? "this_ride" : "this_run"))
                            .font(KondisFont.labelMedium)
                            .foregroundStyle(Palette.accentText)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(verbatim: stats.cycling ? formatSpeed(speed, units: units) : formatPace(speed, units: units))
                        .font(KondisFont.titleSmall)
                        .foregroundStyle(Palette.text)
                    if let difference {
                        Text(verbatim: stats.differenceLabel(difference, units: units))
                            .font(KondisFont.bodySmall)
                            .foregroundStyle(stats.isFaster(difference) ? Palette.success : Palette.danger)
                    } else {
                        Text(verbatim: "—").font(KondisFont.bodySmall).foregroundStyle(Palette.textMuted)
                    }
                    HStack(spacing: 3) {
                        Image(systemName: "timer").font(.caption2)
                        Text(verbatim: formatDuration(activity.metrics?.movingTime ?? activity.metrics?.elapsedTime))
                            .font(KondisFont.labelSmall)
                    }
                    .foregroundStyle(Palette.textMuted)
                }
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Palette.textMuted)
            }
            .padding(16)
            .kondisPanelBackground()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("matched-activity-\(activity.id)")
    }
}
