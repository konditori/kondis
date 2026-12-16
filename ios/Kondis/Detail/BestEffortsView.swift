import KondisCore
import SwiftUI

@Observable
final class BestEffortsModel {
    private(set) var history: BestEffortHistory?
    private(set) var loading = true
    private(set) var error: ActionError?
    private let app: AppModel

    init(app: AppModel = .shared) { self.app = app }

    func load(sport: String, type: String) async {
        loading = true
        error = nil
        defer { loading = false }
        do {
            history = try await app.api().bestEfforts(sport: sport, type: type)
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not load best efforts", error)
            self.error = error.toActionError("could_not_load_best_efforts")
        }
    }
}

/// The athlete's history of one best effort, the all-time podium first, as the Android client's
/// BestEffortsScreen. Choosing another sport or effort opens it on top, as Android does, so back returns to
/// the one before.
struct BestEffortsView: View {
    let sport: String
    let type: String
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator
    @State private var model = BestEffortsModel()

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                sportTabs
                if let error = model.error {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "icloud.slash").foregroundStyle(Palette.danger)
                        ActionErrorText(error: error)
                    }
                    .padding(.horizontal, 20)
                }
                if let history = model.history {
                    content(history)
                } else if model.loading {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                }
            }
            .padding(.top, 8)
            .padding(.bottom, 32)
        }
        .refreshable { await model.load(sport: sport, type: type) }
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(tr("best_efforts"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { navigator.push(.settings) } label: { Image(systemName: "gearshape") }
                    .accessibilityLabel(tr("settings"))
                    .accessibilityIdentifier("best-efforts-settings")
            }
        }
        .task { await model.load(sport: sport, type: type) }
        .accessibilityIdentifier("best-efforts")
    }

    private var sportTabs: some View {
        HStack(spacing: 8) {
            sportTab(tr("run"), id: "run") { open(sport: "run", type: "5k") }
            sportTab(tr("ride"), id: "ride") { open(sport: "ride", type: "10k") }
        }
        .padding(.horizontal, 20)
        .accessibilityLabel(tr("best_effort_sport"))
    }

    private func sportTab(_ label: String, id: String, action: @escaping () -> Void) -> some View {
        let selected = sport == id
        return Button(action: action) {
            Text(label)
                .font(KondisFont.labelLarge)
                .foregroundStyle(Palette.text)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(
                    RoundedRectangle(cornerRadius: Radius.panel)
                        .fill(selected ? Palette.accentSoft : Palette.surfaceMuted)
                )
                .overlay(RoundedRectangle(cornerRadius: Radius.panel).strokeBorder(Palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("best-efforts-sport-\(id)")
    }

    @ViewBuilder
    private func content(_ history: BestEffortHistory) -> some View {
        let units = app.units
        Text(tr(sport == "ride" ? "cycling_performance" : "running_performance"))
            .font(KondisFont.titleLarge)
            .foregroundStyle(Palette.text)
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .accessibilityAddTraits(.isHeader)
        effortSelector(history)
        let podium = BestEffortText.podium(history.efforts)
        if !podium.isEmpty {
            sectionTitle(tr("all_time_ranking"), tr("your_efforts", DetailText.effortLabel(type)))
            ForEach(Array(podium.enumerated()), id: \.offset) { _, effort in
                EffortCard(effort: effort, history: history, units: units)
            }
        }
        sectionTitle(tr("every_result"), tr("effort_history"))
        if history.efforts.isEmpty {
            Text(tr("no_efforts_yet", DetailText.effortLabel(type)))
                .foregroundStyle(Palette.textMuted)
                .padding(.horizontal, 20)
        }
        ForEach(Array(history.efforts.reversed().enumerated()), id: \.offset) { _, effort in
            EffortCard(effort: effort, history: history, units: units)
        }
    }

    private func effortSelector(_ history: BestEffortHistory) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(tr("effort")).font(KondisFont.labelLarge).foregroundStyle(Palette.text).padding(.horizontal, 20)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(history.options, id: \.type) { option in
                        let selected = option.type == type
                        Button { open(sport: history.sport, type: option.type) } label: {
                            Text(DetailText.effortLabel(option.type))
                                .font(KondisFont.labelLarge)
                                .foregroundStyle(selected ? Palette.onAccent : Palette.text)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 9)
                                .background(
                                    RoundedRectangle(cornerRadius: Radius.control)
                                        .fill(selected ? Palette.accent : Palette.surfaceMuted)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: Radius.control)
                                        .strokeBorder(selected ? Color.clear : Palette.border, lineWidth: 1)
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("best-efforts-option-\(option.type)")
                    }
                }
                .padding(.horizontal, 20)
            }
        }
    }

    private func sectionTitle(_ eyebrow: String, _ title: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(eyebrow).font(KondisFont.labelMedium).foregroundStyle(Palette.accentText)
            Text(title).font(KondisFont.titleLarge).foregroundStyle(Palette.text).accessibilityAddTraits(.isHeader)
        }
        .padding(.horizontal, 20)
        .padding(.top, 18)
        .padding(.bottom, 2)
    }

    /// Opens another sport or effort on top of this one; the one on show stays as it is.
    private func open(sport newSport: String, type newType: String) {
        guard newSport != sport || newType != type else { return }
        navigator.push(.bestEfforts(sport: newSport, type: newType))
    }
}

/// One result: the activity it came from, when, the figure, and its place on the all-time podium.
private struct EffortCard: View {
    let effort: BestEffortHistoryEffort
    let history: BestEffortHistory
    let units: UnitSystem

    var body: some View {
        let podium = (1 ... 3).contains(effort.overallRank)
        NavigationLink(value: Route.activity(id: effort.activityId)) {
            HStack(spacing: 12) {
                if podium {
                    MedalIcon(tint: DetailText.medalColor(effort.overallRank)).frame(width: 34, height: 38)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: effort.activityName ?? sportLabel(effort.sport))
                        .font(KondisFont.titleSmall)
                        .foregroundStyle(Palette.text)
                    Text(verbatim: formatDateTime(effort.startedAt))
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                    Text(verbatim: BestEffortText.value(
                        effort.value, valueKind: history.valueKind, distance: history.distance, units: units
                    ))
                    .font(KondisFont.titleMedium)
                    .foregroundStyle(Palette.text)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Text(verbatim: podium ? "#\(effort.overallRank)" : "—")
                    .font(KondisFont.titleSmall)
                    .foregroundStyle(Palette.text)
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Palette.textMuted)
            }
            .padding(16)
            .kondisPanelBackground()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
        .accessibilityIdentifier("best-effort-\(effort.activityId)")
    }
}
