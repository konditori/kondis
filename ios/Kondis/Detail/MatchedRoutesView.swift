import KondisCore
import SwiftUI

@Observable
final class MatchedRoutesModel {
    private var loaded: MatchedRouteEfforts?
    private(set) var loading = false
    private(set) var error: ActionError?
    private let app: AppModel

    init(app: AppModel = .shared) { self.app = app }

    /// The activities on the route, by the years of the device's calendar and time zone as they are now.
    var route: MatchedRouteEfforts? { loaded?.by(.current) }

    func load(_ id: String) async {
        loading = loaded == nil
        error = nil
        defer { loading = false }
        do {
            loaded = try await Self.read(app.api().matchedRoutes(id: id))
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not load matched routes", error)
            self.error = error.toActionError("could_not_load_matched_routes")
        }
    }

    /// Away from the main thread, as every date is read and the activities are ranked.
    @concurrent
    private nonisolated static func read(_ history: MatchedRouteHistory) async -> MatchedRouteEfforts {
        MatchedRouteEfforts(history: history)
    }
}

/// Every activity on the same route as this one, laid out as best efforts are, as the Android client's
/// MatchedRoutesScreen: the fastest three on a record card, every effort on a chart that pins to the top and
/// follows the list, opened on the activity the screen was opened from, and the list grouped by year with each
/// year's best three marked. Faster means a better pace for a run and a higher speed for a ride.
struct MatchedRoutesView: View {
    let id: String
    @Environment(AppModel.self) private var app
    @State private var model = MatchedRoutesModel()
    @State private var sync = BestEffortsSync()

    var body: some View {
        let route = model.route
        Group {
            if let route {
                page(route)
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
        .navigationTitle(tr(route?.cycling == true ? "matched_rides" : "matched_runs"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load(id) }
        .accessibilityIdentifier("matched-routes")
    }

    private func page(_ route: MatchedRouteEfforts) -> some View {
        let units = app.units
        let charted = route.charted
        return SyncedHistoryScroll(sync: sync) { id, proxy in
            guard let year = route.efforts.first(where: { $0.activity.id == id })?.year else { return false }
            proxy.scrollTo(HistoryYearID(year: year), anchor: .top)
            return true
        } content: {
            // The progress chart is a section header, so it pins under the navigation bar while the history
            // scrolls under it.
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                if let error = model.error { BestEffortsErrorLine(error: error) }
                Text(tr("compare_route_activities", route.efforts.count))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
                    .padding(.horizontal, 20)
                    .padding(.top, 16)
                if route.efforts.isEmpty {
                    Text(tr("no_matched_route_data"))
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(Palette.textMuted)
                        .padding(.horizontal, 20)
                        .padding(.top, 24)
                } else {
                    RecordPodium(podium: podium(route, units: units), identifier: "matched-activity")
                    if charted.count >= 2 {
                        BestEffortSection(
                            title: tr("progress_over_time"),
                            note: route.averageSpeed.map { tr("average_value", route.performance($0, units: units)) }
                        )
                        Section {
                            history(route, units: units)
                        } header: {
                            RouteChart(route: route, units: units, link: sync.chart).pinnedChart(sync)
                        }
                        .onChange(of: charted.map(\.activity.id), initial: true) { _, ids in sync.reset(charted: ids) }
                    } else {
                        history(route, units: units)
                    }
                }
            }
            .padding(.bottom, 32)
        }
        .refreshable { await model.load(id) }
    }

    /// The fastest three: "Route PR", then "2nd fastest on this route" and the third.
    private func podium(_ route: MatchedRouteEfforts, units: UnitSystem) -> [PodiumEntry] {
        route.podium.map { effort in
            let rank = effort.overallRank
            return PodiumEntry(
                rank: rank,
                title: rank == 1 ? tr("route_pr") : tr("ranked_fastest_on_route", rankOrdinal(rank)),
                value: route.performance(effort.speed, units: units),
                secondary: MatchedRouteEfforts.movingTime(effort.activity),
                name: effort.activity.displayName,
                date: formatDate(effort.activity.startedAt),
                activityId: effort.activity.id
            )
        }
    }

    /// Every activity on the route by year, newest first, each year's best three marked and the activity the
    /// screen was opened from tagged.
    @ViewBuilder
    private func history(_ route: MatchedRouteEfforts, units: UnitSystem) -> some View {
        BestEffortSection(title: tr("effort_history"))
        let tag = tr(route.cycling ? "this_ride" : "this_run")
        ForEach(route.years, id: \.year) { year in
            VStack(alignment: .leading, spacing: 0) {
                YearHeader(year: year.year, best: route.performance(year.best?.speed, units: units))
                KondisPanel {
                    ForEach(Array(year.efforts.enumerated()), id: \.element.activity.id) { index, effort in
                        if index > 0 { Hairline().padding(.leading, 16) }
                        SyncedRow(id: effort.activity.id, sync: sync) {
                            EffortHistoryRow(
                                day: formatDate(effort.at, template: "dMMM"),
                                name: effort.activity.displayName,
                                value: route.performance(effort.speed, units: units),
                                secondary: MatchedRouteEfforts.movingTime(effort.activity),
                                yearRank: effort.yearRank,
                                year: year.year,
                                activityId: effort.activity.id,
                                identifier: "matched-activity",
                                tag: effort.activity.id == route.sourceActivityId ? tag : nil
                            )
                        }
                    }
                }
                .padding(.horizontal, 16)
            }
            .id(HistoryYearID(year: year.year))
        }
    }
}

/// Every effort on the route over time, faster up, opened on the activity the screen was opened from. Values are
/// in the units shown, so a run's pace steps in whole minutes and reads 5:00, and a ride's speed reads as a bare
/// number of km/h or mph.
private struct RouteChart: View {
    let route: MatchedRouteEfforts
    let units: UnitSystem
    let link: ProgressChartLink

    var body: some View {
        let cycling = route.cycling
        let units = units
        let route = route
        KondisPanel {
            ProgressChart(
                points: route.points(units: units),
                formatValue: { value in
                    route.performance(
                        MatchedRouteEfforts.speed(chartValue: value, cycling: cycling, units: units), units: units
                    )
                },
                formatTick: { MatchedRouteEfforts.tickLabel($0, cycling: cycling) },
                formatDate: { formatDate($0, template: "yMMMd") },
                higherIsBetter: cycling,
                durations: !cycling,
                link: link,
                opensOn: route.sourceIndex
            )
            .padding(16)
        }
        .padding(.horizontal, 16)
    }
}
