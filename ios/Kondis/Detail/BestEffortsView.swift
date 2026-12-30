import KondisCore
import SwiftUI

@Observable
final class BestEffortsModel {
    private(set) var page: BestEffortPage?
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
        if page?.history.sport != sport { page = nil }
        loading = true
        error = nil
        do {
            let loaded = try await Self.read(app.api().bestEfforts(sport: sport, type: type))
            guard current == generation else { return }
            page = loaded
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not load best efforts", error)
            guard current == generation else { return }
            self.error = error.toActionError("could_not_load_best_efforts")
        }
        if current == generation { loading = false }
    }

    /// Away from the main thread: a long history has thousands of dates to read.
    @concurrent
    private nonisolated static func read(_ history: BestEffortHistory) async -> BestEffortPage {
        BestEffortPage(history)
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
    @State private var sync = BestEffortsSync()

    init(sport: String, type: String) {
        _sport = State(initialValue: sport)
        _type = State(initialValue: type)
    }

    var body: some View {
        SyncedHistoryScroll(sync: sync, reveal: reveal) {
            // The progress chart is a section header, so it pins under the navigation bar while the history
            // scrolls under it.
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                BestEffortsSportSwitch(sport: sport, onSelect: select)
                if sport == strengthSport {
                    StrengthBestsSections(model: strength, units: app.units, sync: sync) {
                        select(sport: strengthSport, type: $0)
                    }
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
        let shown = model.page.flatMap { $0.history.sport == sport ? $0 : nil }
        if let history = shown?.history {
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
        if let shown {
            let history = shown.history
            let label = DetailText.effortLabel(history.type)
            if !shown.podium.isEmpty {
                RecordPodium(
                    podium: shown.podium.map { podiumEntry($0, history: history, label: label, units: units) },
                    identifier: "best-effort"
                )
            }
            if shown.charted.count >= 2 {
                BestEffortSection(title: tr("progress_over_time"))
                Section {
                    historyList(shown, label: label, units: units)
                } header: {
                    TrendChart(page: shown, units: units, link: sync.chart).pinnedChart(sync)
                }
                .onChange(of: shown.charted, initial: true) { _, ids in sync.reset(charted: ids) }
            } else {
                historyList(shown, label: label, units: units)
            }
        } else if model.loading {
            ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
        }
    }

    @ViewBuilder
    private func historyList(_ page: BestEffortPage, label: String, units: UnitSystem) -> some View {
        let history = page.history
        if page.years.isEmpty {
            Text(tr("no_efforts_yet", label))
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.textMuted)
                .padding(.horizontal, 20)
                .padding(.top, 24)
        } else {
            // Annual bests: each year ranks on its own, so this year's best still counts when the all-time
            // record is out of reach.
            BestEffortSection(title: tr("effort_history"))
            ForEach(page.years, id: \.year) { year in
                VStack(alignment: .leading, spacing: 0) {
                    YearHeader(
                        year: year.year,
                        best: BestEffortText.value(year.best.value, valueKind: history.valueKind, units: units)
                    )
                    KondisPanel {
                        ForEach(Array(year.efforts.enumerated()), id: \.element.activityId) { index, effort in
                            if index > 0 { Hairline().padding(.leading, 16) }
                            SyncedRow(id: effort.activityId, sync: sync) {
                                EffortHistoryRow(
                                    day: page.day(effort, template: "dMMM"),
                                    name: effort.activityName ?? sportLabel(effort.sport),
                                    value: BestEffortText.value(effort.value, valueKind: history.valueKind, units: units),
                                    secondary: BestEffortText.secondary(effort, history: history, units: units),
                                    yearRank: effort.yearRank,
                                    year: effort.year,
                                    activityId: effort.activityId,
                                    identifier: "best-effort"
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

    /// Brings row `id` of the chart, not laid out yet, toward view: for a run or ride its year, for a lift past
    /// workouts down to it. False when there is no such row.
    private func reveal(_ id: String, proxy: ScrollViewProxy) -> Bool {
        if sport == strengthSport {
            sync.want(id)
            return true
        }
        guard let year = model.page?.history.efforts.first(where: { $0.activityId == id })?.year else { return false }
        proxy.scrollTo(HistoryYearID(year: year), anchor: .top)
        return true
    }

    /// An all-time podium effort on the record card: "5K PR", "2nd fastest 10K", "Longest ride, 2nd best".
    private func podiumEntry(
        _ effort: BestEffortHistoryEffort,
        history: BestEffortHistory,
        label: String,
        units: UnitSystem
    ) -> PodiumEntry {
        let rank = effort.overallRank
        let title = BestEffortText.rankTitle(rank: rank, valueKind: history.valueKind, label: label, ordinal: rankOrdinal(rank))
        return PodiumEntry(
            rank: rank,
            title: AppTranslations.shared.string(title.key, title.arguments),
            value: BestEffortText.value(effort.value, valueKind: history.valueKind, units: units),
            secondary: BestEffortText.secondary(effort, history: history, units: units),
            name: effort.activityName ?? sportLabel(effort.sport),
            date: formatDate(effort.startedAt),
            activityId: effort.activityId
        )
    }
}

/// A page whose history and pinned progress chart follow each other through `sync`: drag the chart and the list
/// glides to it, scroll the list and the chart glides to match.
struct SyncedHistoryScroll<Content: View>: View {
    let sync: BestEffortsSync
    /// Brings row `id`, which is not laid out yet, toward view, so it can be scrolled to once it is; false when
    /// there is no such row.
    let reveal: (_ id: String, _ proxy: ScrollViewProxy) -> Bool
    @ViewBuilder var content: Content

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView { content }
                .coordinateSpace(.named(BestEffortsSync.space))
                .onGeometryChange(for: CGFloat.self, of: \.size.height) { sync.viewportChanged(height: $0) }
                .followsListRequests(sync)
                // Only a drag the person makes says the list leads; scrolls made in code do not.
                .onUserScroll(.vertical) { sync.leader = .list }
                .onChange(of: sync.chart.position) { _, position in
                    guard sync.leader == .chart, let position else { return }
                    follow(position, proxy: proxy)
                }
                .onChange(of: sync.listPosition) { _, position in
                    guard sync.leader == .list, let position else { return }
                    sync.chart.scroll(to: position)
                }
        }
        .onAppear { sync.chart.onDrag = { [weak sync] in sync?.leader = .chart } }
    }

    /// Scrolls the history to the chart's `position`, as the chart is dragged. From iOS 18 it glides with the
    /// chart. Until the row the position falls on is laid out, and on iOS 17, which cannot scroll a list to an
    /// exact offset, it moves a row at a time, bringing the newest effort in view up under the chart.
    private func follow(_ position: Double, proxy: ScrollViewProxy) {
        if #available(iOS 18.0, *), let target = sync.listTarget(position) {
            sync.shownInList = nil
            sync.scrollList(bringing: target)
            return
        }
        let newest = if #available(iOS 18.0, *) {
            Int(position.rounded(.down))
        } else {
            ProgressChartMath.newestInView(position: position, count: sync.charted.count)
        }
        guard newest != sync.shownInList else { return }
        sync.shownInList = newest
        showInList(newest, proxy: proxy)
    }

    /// Scrolls the history so effort `index` of the chart sits just under the pinned chart. A row that is not
    /// laid out yet has no frame, so first `reveal` brings it toward view, and the row is scrolled to once it is
    /// laid out.
    private func showInList(_ index: Int, proxy: ScrollViewProxy) {
        guard sync.charted.indices.contains(index) else { return }
        let id = sync.charted[index]
        sync.listRequests += 1
        if sync.isLaidOut(id) {
            proxy.scrollTo(HistoryRowID(id: id), anchor: .top)
            return
        }
        guard reveal(id, proxy) else { return }
        let request = sync.listRequests
        Task {
            // Wait for the row to be laid out, a few frames at most.
            for _ in 0 ..< 5 {
                try? await Task.sleep(for: .milliseconds(50))
                // A newer request has moved the list since.
                guard sync.listRequests == request, sync.leader == .chart else { return }
                if sync.isLaidOut(id) {
                    proxy.scrollTo(HistoryRowID(id: id), anchor: .top)
                    return
                }
            }
        }
    }
}

/// A history row's scroll mark: a run or ride's activity id, or a lift's workout id.
private struct HistoryRowID: Hashable {
    let id: String
}

/// A row of the history under a pinned chart, keeping the screen's sync told where it is. Above it is a clear
/// mark the pinned chart's height, pulled back up so the row stays put, so scrolling the mark to the top leaves
/// the row just under the chart.
struct SyncedRow<Content: View>: View {
    let id: String
    let sync: BestEffortsSync
    @ViewBuilder var content: Content

    var body: some View {
        let chartHeight = sync.chartHeight
        VStack(spacing: 0) {
            Color.clear
                .frame(height: chartHeight)
                .id(HistoryRowID(id: id))
                .accessibilityHidden(true)
            content
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(BestEffortsSync.space)) } action: { frame in
                    sync.rowMoved(id, frame: frame)
                }
                .onDisappear { sync.rowGone(id) }
        }
        .padding(.top, -chartHeight)
        // A row reused for another workout or effort is a new row, so the old one is reported gone.
        .id(id)
    }
}

extension View {
    /// Makes this chart the one a section pins under the navigation bar, on the page's background, and tells
    /// the screen's sync where it is.
    func pinnedChart(_ sync: BestEffortsSync) -> some View {
        padding(.vertical, 8)
            .background(Palette.page)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(BestEffortsSync.space)) } action: {
                sync.chartMoved($0)
            }
            .accessibilityIdentifier("best-efforts-chart")
    }
}

/// A year of a history's scroll mark, to scroll to before its rows are laid out.
struct HistoryYearID: Hashable {
    let year: Int
}

/// Keeps the pinned chart and the history under it on the same efforts, as on Android. Each has a position in
/// efforts (HistorySync): drag the chart and the list glides so the history under the chart is at the chart's
/// position; scroll the list and the chart glides to the list's. Whichever the person last dragged leads, so the
/// other catching up never echoes back.
@Observable
final class BestEffortsSync {
    enum Leader { case chart, list }

    /// An offset to scroll the list to.
    struct ListRequest: Equatable {
        let y: CGFloat
        /// Tells one request from the next for the same offset.
        let serial: Int
    }

    /// Where the list is scrolled to, and how far its content is inset at the top, from iOS 18's scroll geometry.
    nonisolated struct ListGeometry: Equatable {
        var offset: CGFloat
        var insetTop: CGFloat
    }

    nonisolated static let space = "best-efforts-scroll"

    let chart = ProgressChartLink()
    /// The list's position in efforts, as it scrolls; nil before a history row is laid out.
    private(set) var listPosition: Double?
    /// The pinned chart's height, padding included, so a row can be scrolled to just under it.
    private(set) var chartHeight: CGFloat = 0
    /// The latest offset the chart has asked the list to scroll to.
    private(set) var listRequest: ListRequest?
    /// A row the chart wants that the list does not show yet, as a lift's past workouts beyond those shown.
    private(set) var wanted: String?
    /// Who the person last dragged; nil until they drag either.
    @ObservationIgnored var leader: Leader?
    /// The charted efforts' activity ids, oldest first, so chart column `i` is `charted[i]`.
    @ObservationIgnored private(set) var charted: [String] = []
    /// Counts the list scrolls the chart asks for, so a late one cannot undo a newer one.
    @ObservationIgnored var listRequests = 0
    /// The effort last brought under the chart a row at a time, so it is not asked for again on every frame.
    @ObservationIgnored var shownInList: Int?
    @ObservationIgnored var listGeometry = ListGeometry(offset: 0, insetTop: 0)
    @ObservationIgnored private var indices: [String: Int] = [:]
    @ObservationIgnored private var rows: [String: CGRect] = [:]
    @ObservationIgnored private var chartFrame: CGRect = .zero
    @ObservationIgnored private var viewportHeight: CGFloat = 0

    func reset(charted ids: [String]) {
        charted = ids
        indices = Dictionary(ids.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        leader = nil
        shownInList = nil
        wanted = nil
        update()
    }

    /// Asks the list to show row `id`, which it does not yet.
    func want(_ id: String) {
        if wanted != id { wanted = id }
    }

    func rowMoved(_ id: String, frame: CGRect) {
        rows[id] = frame
        update()
    }

    func rowGone(_ id: String) {
        rows[id] = nil
        update()
    }

    func chartMoved(_ frame: CGRect) {
        chartFrame = frame
        if frame.height != chartHeight { chartHeight = frame.height }
        update()
    }

    func viewportChanged(height: CGFloat) {
        viewportHeight = height
        update()
    }

    /// Whether row `id` is laid out, so it can be scrolled to directly.
    func isLaidOut(_ id: String) -> Bool { rows[id] != nil }

    /// Where in the list, in its visible coordinates, the chart's `position` falls; nil when the row it falls
    /// on is not laid out.
    func listTarget(_ position: Double) -> Double? {
        HistorySync.listTarget(position: position, tops: tops)
    }

    /// Scrolls the list so `target`, in its visible coordinates, sits at the bottom of the chart once pinned.
    /// The list's coordinates start where the chart pins, so that is the chart's height: the pinned chart's
    /// bottom, not where it is now, since scrolling a list whose chart has not pinned yet moves the chart too,
    /// until it pins.
    func scrollList(bringing target: Double) {
        let by = CGFloat(target) - chartHeight
        // Already there, give or take a quarter of a point.
        guard abs(by) > 0.25 else { return }
        // The scroll geometry's offset counts the inset under the navigation bar, starting at minus the inset;
        // ScrollPosition counts from the top of the content.
        let y = listGeometry.offset + listGeometry.insetTop + by
        listRequest = ListRequest(y: y, serial: (listRequest?.serial ?? 0) + 1)
    }

    /// Each laid-out history row's top by chart index.
    private var tops: [Int: Double] {
        var tops: [Int: Double] = [:]
        for (id, frame) in rows {
            if let index = indices[id] { tops[index] = Double(frame.minY) }
        }
        return tops
    }

    private func update() {
        let position = HistorySync.position(tops: tops, floor: Double(chartFrame.maxY))
        if position != listPosition { listPosition = position }
        // Rows with no point on the chart, such as a workout with no working set, are not counted.
        let spans = rows.filter { indices[$0.key] != nil }
            .mapValues { HistoryRowSpan(minY: Double($0.minY), maxY: Double($0.maxY)) }
        // As on Strava, the chart fills in the dots of the efforts the list has reached: the newest down to the
        // lowest row on screen. Before the history scrolls into view none are filled.
        let reached = HistorySync.lowestRow(spans, above: Double(viewportHeight))
            .flatMap { indices[$0] } ?? charted.count
        if reached != chart.reachedFrom { chart.reachedFrom = reached }
    }
}

extension View {
    /// Scrolls this list to the offsets `sync` asks for, and tells it where the list is. Only from iOS 18, which
    /// can scroll to an exact offset; before it the list follows the chart a row at a time.
    @ViewBuilder
    fileprivate func followsListRequests(_ sync: BestEffortsSync) -> some View {
        if #available(iOS 18.0, *) {
            modifier(ListScroller(sync: sync))
        } else {
            self
        }
    }
}

@available(iOS 18.0, *)
private struct ListScroller: ViewModifier {
    let sync: BestEffortsSync
    @State private var position = ScrollPosition()

    func body(content: Content) -> some View {
        content
            .scrollPosition($position)
            .onScrollGeometryChange(for: BestEffortsSync.ListGeometry.self) { geometry in
                BestEffortsSync.ListGeometry(offset: geometry.contentOffset.y, insetTop: geometry.contentInsets.top)
            } action: { _, geometry in
                sync.listGeometry = geometry
            }
            .onChange(of: sync.listRequest) { _, request in
                guard let request else { return }
                position.scrollTo(y: request.y)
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

/// One of the best three on a record card.
struct PodiumEntry: Hashable {
    let rank: Int
    /// What it is: "5K PR", "2nd fastest 10K", "Route PR".
    let title: String
    let value: String
    /// A pace, a speed or a time beside the value, if there is one.
    let secondary: String?
    let name: String
    let date: String
    let activityId: String
}

/// A record card: the best, large and named for what it is ("5K PR"), with the second and third best beside
/// each other below it. Each opens its activity, marked `identifier`-activity id for tests.
struct RecordPodium: View {
    let podium: [PodiumEntry]
    let identifier: String

    var body: some View {
        if let best = podium.first {
            card(best, rest: Array(podium.dropFirst()))
        }
    }

    private func card(_ best: PodiumEntry, rest: [PodiumEntry]) -> some View {
        KondisPanel {
            NavigationLink(value: Route.activity(id: best.activityId)) {
                HStack(spacing: 16) {
                    RankDisc(rank: best.rank, size: 52)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: best.title)
                            .font(KondisFont.labelLarge)
                            .foregroundStyle(Palette.textMuted)
                        HStack(alignment: .lastTextBaseline, spacing: 8) {
                            Text(verbatim: best.value)
                                .font(KondisFont.displaySmall)
                                .foregroundStyle(Palette.text)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                            if let secondary = best.secondary {
                                Text(verbatim: secondary)
                                    .font(KondisFont.titleMedium)
                                    .foregroundStyle(Palette.textMuted)
                                    .lineLimit(1)
                            }
                        }
                        Text(verbatim: "\(best.name) · \(best.date)")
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
            .accessibilityIdentifier("\(identifier)-\(best.activityId)")
            if !rest.isEmpty {
                Hairline()
                HStack(spacing: 0) {
                    ForEach(Array(rest.enumerated()), id: \.element.activityId) { index, entry in
                        if index > 0 { VerticalHairline() }
                        runnerUp(entry)
                    }
                    if rest.count == 1 { Color.clear.frame(maxWidth: .infinity) }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 20)
    }

    private func runnerUp(_ entry: PodiumEntry) -> some View {
        NavigationLink(value: Route.activity(id: entry.activityId)) {
            HStack(spacing: 10) {
                RankDisc(rank: entry.rank, size: 30)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: entry.value)
                        .font(KondisFont.titleMedium)
                        .foregroundStyle(Palette.text)
                        .lineLimit(1)
                    Text(verbatim: entry.date)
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
        .accessibilityLabel(entry.title)
        .accessibilityValue(Text(verbatim: "\(entry.value), \(entry.date)"))
        .accessibilityIdentifier("\(identifier)-\(entry.activityId)")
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

/// A year of an effort history, with the best of it.
struct YearHeader: View {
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

/// A row of an effort history: the day, without the year its group already gives, and the activity's name, a
/// medal when it was one of that year's best three, and the value with `secondary` under it. `tag` marks a row
/// out, such as the activity the screen was opened from. It opens the activity, marked `identifier`-activity id
/// for tests.
struct EffortHistoryRow: View {
    let day: String
    let name: String
    let value: String
    let secondary: String?
    let yearRank: Int
    let year: Int
    let activityId: String
    let identifier: String
    var tag: String?

    var body: some View {
        NavigationLink(value: Route.activity(id: activityId)) {
            HStack(spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 8) {
                        Text(verbatim: day)
                            .font(KondisFont.titleSmall)
                            .foregroundStyle(Palette.text)
                        if let tag { RowTag(text: tag) }
                    }
                    Text(verbatim: name)
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if (1 ... 3).contains(yearRank) {
                    YearMedal(rank: yearRank, year: year)
                }
                VStack(alignment: .trailing, spacing: 0) {
                    Text(verbatim: value)
                        .font(KondisFont.titleMedium)
                        .foregroundStyle(Palette.text)
                    if let secondary {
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
        .accessibilityIdentifier("\(identifier)-\(activityId)")
    }
}

/// A short label in the accent colour beside a row's date, such as "This run".
private struct RowTag: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .font(KondisFont.labelSmall)
            .foregroundStyle(Palette.accentText)
            .lineLimit(1)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(RoundedRectangle(cornerRadius: 4).fill(Palette.accentSoft))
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
    let page: BestEffortPage
    let units: UnitSystem
    let link: ProgressChartLink

    var body: some View {
        let kind = page.history.valueKind
        let units = units
        KondisPanel {
            ProgressChart(
                points: page.points,
                formatValue: { BestEffortText.value($0, valueKind: kind, units: units) },
                formatTick: { BestEffortText.value($0, valueKind: kind, units: units) },
                formatDate: { formatDate($0, template: "yMMMd") },
                higherIsBetter: page.history.higherIsBetter,
                durations: kind == "duration",
                link: link
            )
            .padding(16)
        }
        .padding(.horizontal, 16)
    }
}
