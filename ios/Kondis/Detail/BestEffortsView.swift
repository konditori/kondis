import KondisCore
import SwiftUI

@Observable
final class BestEffortsModel {
    private(set) var history: BestEffortHistory?
    private(set) var loading = true
    private(set) var error: ActionError?
    private let app: AppModel
    /// Bumped by every load, so an older one that finishes late cannot overwrite a newer one.
    private var generation = 0

    init(app: AppModel = .shared) { self.app = app }

    func load(sport: String, type: String) async {
        generation += 1
        let current = generation
        // Another effort of the same sport keeps the list in place while it loads, so the chips hold still.
        if history?.sport != sport { history = nil }
        loading = true
        error = nil
        do {
            let loaded = try await app.api().bestEfforts(sport: sport, type: type)
            guard current == generation else { return }
            history = loaded
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not load best efforts", error)
            guard current == generation else { return }
            self.error = error.toActionError("could_not_load_best_efforts")
        }
        if current == generation { loading = false }
    }
}

/// Best efforts for a sport, as the Android client's BestEffortsScreen: running and riding records by effort
/// type, or a lift's records under Strength, where the type is the exercise id, or empty for the lift trained
/// most lately. Switching sport, effort or lift changes this screen in place, so back still leaves best efforts.
struct BestEffortsView: View {
    @Environment(AppModel.self) private var app
    @State private var sport: String
    @State private var type: String
    @State private var model = BestEffortsModel()
    @State private var strength = StrengthBestsModel()

    init(sport: String, type: String) {
        _sport = State(initialValue: sport)
        _type = State(initialValue: type)
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                BestEffortsSportSwitch(sport: sport, onSelect: select)
                if sport == strengthSport {
                    StrengthBestsSections(model: strength, units: app.units) { select(sport: strengthSport, type: $0) }
                } else {
                    efforts
                }
            }
            .padding(.bottom, 32)
        }
        .refreshable { await load() }
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(tr("best_efforts"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(sport)/\(type)") { await load() }
        .accessibilityIdentifier("best-efforts")
    }

    private func load() async {
        if sport == strengthSport {
            await strength.load(exerciseId: type.isEmpty ? nil : type)
        } else {
            await model.load(sport: sport, type: type)
        }
    }

    private func select(sport newSport: String, type newType: String) {
        guard newSport != sport || newType != type else { return }
        sport = newSport
        type = newType
    }

    @ViewBuilder
    private var efforts: some View {
        let units = app.units
        // Until the other sport has loaded, the last one's efforts are not shown under it.
        let shown = model.history.flatMap { $0.sport == sport ? $0 : nil }
        if let history = shown {
            ChoiceChips(
                label: tr("effort"),
                choices: history.options.map { ChipChoice(key: $0.type, label: DetailText.effortLabel($0.type)) },
                selected: type,
                identifier: "best-efforts-option"
            ) { select(sport: history.sport, type: $0) }
        }
        if let error = model.error {
            BestEffortsErrorLine(error: error)
        }
        if let history = shown {
            let label = DetailText.effortLabel(history.type)
            let podium = BestEffortText.podium(history.efforts)
            if !podium.isEmpty {
                RecordHero(podium: podium, history: history, label: label, units: units)
            }
            TrendChart(history: history, units: units)
            let years = BestEffortText.years(history.efforts)
            if years.isEmpty {
                Text(tr("no_efforts_yet", label))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
                    .padding(.horizontal, 20)
                    .padding(.top, 24)
            } else {
                // Annual bests: each year ranks on its own, so this year's best still counts when the all-time
                // record is out of reach.
                BestEffortSection(title: tr("effort_history"))
                ForEach(years, id: \.year) { year in
                    YearHeader(
                        year: year.year,
                        best: BestEffortText.value(year.best.value, valueKind: history.valueKind, units: units)
                    )
                    KondisPanel {
                        ForEach(Array(year.efforts.enumerated()), id: \.element.activityId) { index, effort in
                            if index > 0 { Hairline().padding(.leading, 16) }
                            HistoryRow(effort: effort, history: history, units: units)
                        }
                    }
                    .padding(.horizontal, 16)
                }
            }
        } else if model.loading {
            ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
        }
    }
}

/// The sport tab that opens a lift's records rather than an effort type.
let strengthSport = "strength"

/// Run, ride and strength as one segmented control, as on the web.
struct BestEffortsSportSwitch: View {
    let sport: String
    let onSelect: (_ sport: String, _ type: String) -> Void

    var body: some View {
        HStack(spacing: 0) {
            segment("run", firstType: "5k", label: tr("run"))
            segment("ride", firstType: "10k", label: tr("ride"))
            segment(strengthSport, firstType: "", label: tr("best_efforts_strength"))
        }
        .padding(3)
        .background(RoundedRectangle(cornerRadius: Radius.control).fill(Palette.surfaceMuted))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Palette.border, lineWidth: 1))
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("best_effort_sport"))
    }

    private func segment(_ key: String, firstType: String, label: String) -> some View {
        let selected = sport == key
        return Button { if !selected { onSelect(key, firstType) } } label: {
            Text(label)
                .font(KondisFont.labelLarge)
                .foregroundStyle(selected ? Palette.text : Palette.textMuted)
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background {
                    if selected {
                        RoundedRectangle(cornerRadius: 5).fill(Palette.surface)
                            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Palette.border, lineWidth: 1))
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("best-efforts-sport-\(key)")
    }
}

/// One choice of a ChoiceChips row: its key and what it reads.
struct ChipChoice: Hashable {
    let key: String
    let label: String
}

/// A labelled row of choices that scrolls sideways, opened at the chosen one so it is always in view.
struct ChoiceChips: View {
    let label: String
    let choices: [ChipChoice]
    let selected: String?
    let identifier: String
    let onSelect: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(label)
                .font(KondisFont.labelMedium)
                .foregroundStyle(Palette.textMuted)
                .padding(.horizontal, 20)
            ScrollViewReader { proxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(choices, id: \.key) { choice in
                            chip(choice.key, choice.label)
                        }
                    }
                    .padding(.horizontal, 16)
                }
                .onAppear { reveal(proxy) }
                .onChange(of: choices.map(\.key)) { reveal(proxy) }
            }
        }
        .padding(.top, 20)
    }

    private func reveal(_ proxy: ScrollViewProxy) {
        guard let selected, choices.contains(where: { $0.key == selected }) else { return }
        proxy.scrollTo(selected, anchor: .center)
    }

    private func chip(_ key: String, _ text: String) -> some View {
        let chosen = key == selected
        return Button { if !chosen { onSelect(key) } } label: {
            Text(verbatim: text)
                .font(KondisFont.labelLarge)
                .foregroundStyle(chosen ? Palette.accentText : Palette.text)
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 14)
                .frame(minHeight: 40)
                .background(RoundedRectangle(cornerRadius: Radius.control).fill(chosen ? Palette.accentSoft : Palette.surface))
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.control)
                        .strokeBorder(chosen ? Palette.accentText : Palette.border, lineWidth: 1)
                )
        }
        .buttonStyle(.plain)
        .id(key)
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier("\(identifier)-\(key)")
    }
}

/// A section heading on the page, with an optional note under it.
struct BestEffortSection: View {
    let title: String
    var note: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(KondisFont.titleLarge)
                .foregroundStyle(Palette.text)
                .accessibilityAddTraits(.isHeader)
            if let note {
                Text(note).font(KondisFont.bodyMedium).foregroundStyle(Palette.textMuted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.top, 28)
        .padding(.bottom, 10)
    }
}

struct BestEffortsErrorLine: View {
    let error: ActionError

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "icloud.slash").foregroundStyle(Palette.danger)
            ActionErrorText(error: error)
        }
        .padding(.horizontal, 20)
        .padding(.top, 20)
    }
}

/// The chevron at the end of a row that opens something.
struct RowChevron: View {
    var visible = true

    var body: some View {
        if visible {
            Image(systemName: "chevron.right")
                .font(.footnote)
                .foregroundStyle(Palette.textMuted)
                .frame(width: 20)
                .padding(.leading, 4)
        } else {
            Color.clear.frame(width: 24, height: 1)
        }
    }
}

/// "1st", "2nd", "3rd" in English, "1:a", "2:a", "3:e" in Swedish, as on the web.
func rankOrdinal(_ rank: Int) -> String { strengthOrdinal(rank) }

/// The all-time best, large, named for what it is ("5K PR"), with the second and third best beside each other
/// below it. Each opens its activity.
private struct RecordHero: View {
    let podium: [BestEffortHistoryEffort]
    let history: BestEffortHistory
    let label: String
    let units: UnitSystem

    var body: some View {
        let best = podium[0]
        let rest = Array(podium.dropFirst())
        KondisPanel {
            NavigationLink(value: Route.activity(id: best.activityId)) {
                HStack(spacing: 16) {
                    RankDisc(rank: best.overallRank, size: 52)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: title(best.overallRank))
                            .font(KondisFont.labelLarge)
                            .foregroundStyle(Palette.textMuted)
                        HStack(alignment: .lastTextBaseline, spacing: 8) {
                            Text(verbatim: value(best))
                                .font(KondisFont.displaySmall)
                                .foregroundStyle(Palette.text)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                            if let secondary = BestEffortText.secondary(best, history: history, units: units) {
                                Text(verbatim: secondary)
                                    .font(KondisFont.titleMedium)
                                    .foregroundStyle(Palette.textMuted)
                                    .lineLimit(1)
                            }
                        }
                        Text(verbatim: "\(best.activityName ?? sportLabel(best.sport)) · \(formatDate(best.startedAt))")
                            .font(KondisFont.bodySmall)
                            .foregroundStyle(Palette.textMuted)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    RowChevron()
                }
                .padding(.leading, 16)
                .padding(.vertical, 16)
                .padding(.trailing, 8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("best-effort-\(best.activityId)")
            if !rest.isEmpty {
                Hairline()
                HStack(spacing: 0) {
                    ForEach(Array(rest.enumerated()), id: \.element.activityId) { index, effort in
                        if index > 0 { VerticalHairline() }
                        runnerUp(effort)
                    }
                    if rest.count == 1 { Color.clear.frame(maxWidth: .infinity) }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 20)
    }

    private func runnerUp(_ effort: BestEffortHistoryEffort) -> some View {
        NavigationLink(value: Route.activity(id: effort.activityId)) {
            HStack(spacing: 10) {
                RankDisc(rank: effort.overallRank, size: 30)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: value(effort))
                        .font(KondisFont.titleMedium)
                        .foregroundStyle(Palette.text)
                        .lineLimit(1)
                    Text(verbatim: formatDate(effort.startedAt))
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(title(effort.overallRank))
        .accessibilityIdentifier("best-effort-\(effort.activityId)")
    }

    /// "5K PR", "2nd fastest 10K", "Longest ride, 2nd best".
    private func title(_ rank: Int) -> String {
        let title = BestEffortText.rankTitle(
            rank: rank, valueKind: history.valueKind, label: label, ordinal: rankOrdinal(rank)
        )
        return AppTranslations.shared.string(title.key, title.arguments)
    }

    private func value(_ effort: BestEffortHistoryEffort) -> String {
        BestEffortText.value(effort.value, valueKind: history.valueKind, units: units)
    }
}

/// The rank in a disc of its medal colour: "PR" for the best, else the place.
private struct RankDisc: View {
    let rank: Int
    let size: CGFloat

    var body: some View {
        Circle()
            .fill(achievementColor(rank))
            .frame(width: size, height: size)
            .overlay {
                Text(verbatim: rank == 1 ? "PR" : String(rank))
                    .font(KondisFont.custom(size > 40 ? 16 : 13, .bold, relativeTo: size > 40 ? .headline : .footnote))
                    .foregroundStyle(Palette.surface)
            }
            .accessibilityHidden(true)
    }
}

private struct YearHeader: View {
    let year: Int
    let best: String

    var body: some View {
        HStack(alignment: .lastTextBaseline) {
            Text(verbatim: String(year))
                .font(KondisFont.titleMedium)
                .foregroundStyle(Palette.text)
                .accessibilityAddTraits(.isHeader)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(tr("best_of_year_value", best))
                .font(KondisFont.bodySmall)
                .foregroundStyle(Palette.textMuted)
        }
        .padding(.horizontal, 20)
        .padding(.top, 16)
        .padding(.bottom, 8)
    }
}

/// An effort in its year, dated without the year, tagged when it was one of that year's best three.
private struct HistoryRow: View {
    let effort: BestEffortHistoryEffort
    let history: BestEffortHistory
    let units: UnitSystem

    var body: some View {
        NavigationLink(value: Route.activity(id: effort.activityId)) {
            HStack(spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: formatDate(effort.startedAt, template: "dMMM"))
                        .font(KondisFont.titleSmall)
                        .foregroundStyle(Palette.text)
                    Text(verbatim: effort.activityName ?? sportLabel(effort.sport))
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if (1 ... 3).contains(effort.yearRank) {
                    YearMedal(rank: effort.yearRank, year: effort.year)
                }
                VStack(alignment: .trailing, spacing: 0) {
                    Text(verbatim: BestEffortText.value(effort.value, valueKind: history.valueKind, units: units))
                        .font(KondisFont.titleMedium)
                        .foregroundStyle(Palette.text)
                    if let secondary = BestEffortText.secondary(effort, history: history, units: units) {
                        Text(verbatim: secondary).font(KondisFont.bodySmall).foregroundStyle(Palette.textMuted)
                    }
                }
                .padding(.leading, 12)
                RowChevron()
            }
            .padding(.leading, 16)
            .padding(.vertical, 12)
            .padding(.trailing, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("best-effort-\(effort.activityId)")
    }
}

/// A medal in the year's colours with the year beside it: one of that year's best three.
private struct YearMedal: View {
    let rank: Int
    let year: Int

    var body: some View {
        HStack(spacing: 3) {
            MedalIcon(tint: achievementColor(rank)).frame(width: 13, height: 15)
            Text(verbatim: String(year))
                .font(KondisFont.labelSmall)
                .foregroundStyle(Palette.text)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .background(RoundedRectangle(cornerRadius: 4).fill(Palette.surfaceMuted))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(tr("ranked_best_of_year", rankOrdinal(rank), String(year)))
    }
}

/// Every effort over time, better up, so a run getting faster climbs.
private struct TrendChart: View {
    let history: BestEffortHistory
    let units: UnitSystem

    var body: some View {
        let points = ProgressChartMath.points(history.efforts)
        if points.count >= 2 {
            let kind = history.valueKind
            let units = units
            BestEffortSection(title: tr("progress_over_time"))
            KondisPanel {
                ProgressChart(
                    points: points,
                    formatValue: { BestEffortText.value($0, valueKind: kind, units: units) },
                    formatTick: { BestEffortText.value($0, valueKind: kind, units: units) },
                    formatDate: { formatDate($0, template: "yMMMd") },
                    higherIsBetter: history.higherIsBetter,
                    durations: kind == "duration"
                )
                .padding(16)
            }
            .padding(.horizontal, 16)
        }
    }
}
