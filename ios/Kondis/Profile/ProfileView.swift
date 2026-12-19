import KondisCore
import SwiftUI
import UIKit

/// A person's page: who they are, their headline records and every activity they have done, a month at a
/// time. [userId] nil is the signed-in account, the You tab.
struct ProfileView: View {
    let userId: String?

    @Environment(AppModel.self) private var app
    @State private var model = ProfileModel()

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ProfileHeader(model: model)
                content
            }
            .padding(.bottom, 32)
        }
        .background(Palette.page.ignoresSafeArea())
        .refreshable { await model.refresh(app: app) }
        .task(id: userId) { await model.load(app: app, id: userId) }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) { toolbarButton }
    }

    @ViewBuilder
    private var toolbarButton: some View {
        if model.own {
            NavigationLink(value: Route.settings) {
                Image(systemName: "gearshape")
            }
            .accessibilityLabel(tr("settings"))
            .accessibilityIdentifier("profile-settings")
        } else if let person = model.person, !person.relation.blockedViewer {
            let blocked = person.relation.blockedByViewer
            Menu {
                Button(role: blocked ? nil : .destructive) {
                    Task { await model.toggleBlock(app: app) }
                } label: {
                    Label(
                        blocked ? tr("unblock") : tr("block"),
                        systemImage: blocked ? "person.crop.circle.badge.checkmark" : "hand.raised"
                    )
                }
                .disabled(model.busy)
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityLabel(tr("more_options"))
            .accessibilityIdentifier("profile-more")
        }
    }

    @ViewBuilder
    private var content: some View {
        if let person = model.person {
            if person.relation.blockedByViewer, !model.own {
                ProfileMessage(title: tr("you_blocked_this_person"), detail: tr("unblock_to_see_activities"))
            } else if !model.canView {
                ProfileMessage(title: tr("follow_to_see_activities"), detail: tr("follow_to_see_activities_description"))
            } else {
                log
            }
        } else if model.loading {
            ProfileLoading()
        } else {
            ProfileMessage(
                title: tr("profile_unavailable"),
                detail: model.loadErrorReason.map { tr("error_reason", $0) } ?? tr("person_not_found")
            )
        }
    }

    @ViewBuilder
    private var log: some View {
        if let records = model.records {
            RecordsRow(records: records, own: model.own, units: app.units)
        }
        if model.activities.isEmpty {
            if model.loading {
                ProfileLoading()
            } else {
                ProfileMessage(
                    title: tr("no_activities"),
                    detail: model.own ? tr("your_activities_description") : tr("athlete_no_activity")
                )
            }
        }
        ForEach(model.months, id: \.month) { month in
            MonthHeader(month: month.month, totals: model.totals[month.month], units: app.units)
            ForEach(month.activities) { activity in
                LogRow(activity: activity, units: app.units)
            }
        }
        if model.loadingMore { ProfileLoading() }
        if model.loadMoreFailed {
            Button {
                Task { await model.loadMore(app: app) }
            } label: {
                Text(tr("profile_load_failed"))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(20)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("profile-load-more-retry")
        }
        if shouldLoadMore(
            nextCursor: model.nextCursor,
            loading: model.loading,
            loadingMore: model.loadingMore,
            loadMoreFailed: model.loadMoreFailed
        ) {
            // The lazy stack builds this only as the end of the log scrolls near, which asks for the next page.
            // Keyed on the count, so a page too short to fill the screen asks for the one after it.
            Color.clear
                .frame(height: 1)
                .task(id: model.activities.count) { await model.loadMore(app: app) }
        }
    }
}

// MARK: - Header

private struct ProfileHeader: View {
    let model: ProfileModel

    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let person = model.person {
                HStack(spacing: 14) {
                    ProfileAvatar(name: person.user.name, path: person.user.avatarUrl, size: 56)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(model.own ? tr("you") : tr("athlete"))
                            .font(KondisFont.labelMedium)
                            .foregroundStyle(Palette.textMuted)
                        Text(verbatim: person.user.name)
                            .font(KondisFont.headlineSmall)
                            .foregroundStyle(Palette.text)
                            .lineLimit(2)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 20)
                .padding(.top, 12)

                if !model.own, !person.relation.blockedViewer {
                    actions(person.relation)
                }
            }
            if let failure = model.actionError {
                ProfileErrorText(message: failure.message, reason: failure.reason)
                    .padding(.horizontal, 20)
                    .padding(.top, 8)
            }
            if model.person != nil, let reason = model.loadErrorReason {
                ProfileErrorText(message: tr("error_generic"), reason: reason)
                    .padding(.horizontal, 20)
                    .padding(.top, 8)
            }
        }
        .padding(.bottom, 8)
    }

    @ViewBuilder
    private func actions(_ relation: SocialRelation) -> some View {
        Group {
            if relation.blockedByViewer {
                // The page says to unblock to see their activities, so the way to do it sits right here.
                Button(tr("unblock")) { Task { await model.toggleBlock(app: app) } }
                    .buttonStyle(.kondisSecondary)
                    .accessibilityIdentifier("profile-unblock")
            } else {
                let action = FollowAction(relation)
                // Following someone is the filled button; undoing a follow or a request is the outlined one.
                if action == .follow {
                    Button(tr(action.labelKey)) { Task { await model.toggleFollow(app: app) } }
                        .buttonStyle(.kondis)
                        .accessibilityIdentifier("profile-follow")
                } else {
                    Button(tr(action.labelKey)) { Task { await model.toggleFollow(app: app) } }
                        .buttonStyle(.kondisSecondary)
                        .accessibilityIdentifier("profile-follow")
                }
            }
        }
        .disabled(model.busy)
        .padding(.horizontal, 20)
        .padding(.top, 14)
        if relation.outgoingRequest {
            Text(tr("request_pending"))
                .font(KondisFont.bodySmall)
                .foregroundStyle(Palette.textMuted)
                .padding(.horizontal, 20)
                .padding(.top, 8)
        }
    }
}

/// The person's photo, loaded with the session's credentials, or their initials until (or instead of) one.
private struct ProfileAvatar: View {
    let name: String
    let path: String?
    let size: CGFloat

    @Environment(AppModel.self) private var app
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Circle()
                    .fill(Palette.accentText)
                    .overlay(
                        Text(verbatim: initials(of: name))
                            .font(KondisFont.custom(size * 0.38, .semibold))
                            .foregroundStyle(Palette.page)
                    )
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
        .task(id: path) {
            guard let path else {
                image = nil
                return
            }
            do {
                let data = try await app.api().data(at: path)
                image = UIImage(data: data)
            } catch {
                logFailure("Could not load the profile photo", error)
            }
        }
    }
}

// MARK: - Records

/// The headline records: fastest 5 km, longest ride and the two best lifts. On your own page it opens your
/// best efforts.
private struct RecordsRow: View {
    let records: ProfileRecords
    let own: Bool
    let units: UnitSystem

    private struct Cell: Hashable {
        let label: String
        let value: String
        let caption: String?
    }

    var body: some View {
        if !records.isEmpty || own {
            if own {
                NavigationLink(value: Route.bestEfforts(sport: "run", type: "5k")) { panel }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("profile-records")
            } else {
                panel
            }
        }
    }

    private var cells: [Cell] {
        var cells: [Cell] = []
        if let run = records.run5k {
            cells.append(Cell(label: tr("profile_fastest_5k"), value: formatDuration(run.value), caption: nil))
        }
        if let ride = records.longestRide {
            cells.append(Cell(
                label: tr("profile_longest_ride"),
                value: formatDistance(ride.value, units: units),
                caption: nil
            ))
        }
        for lift in records.topLifts {
            guard let e1rm = lift.e1rm else { continue }
            cells.append(Cell(
                label: lift.exercise.name,
                value: estimateIn(e1rm.value, units.weightUnit),
                caption: tr("strength_e1rm_short")
            ))
        }
        return cells
    }

    private var panel: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 2) {
                Text(tr("profile_records"))
                    .font(KondisFont.titleSmall)
                    .foregroundStyle(Palette.text)
                Spacer()
                if own {
                    Text(tr("profile_all_best_efforts"))
                        .font(KondisFont.labelMedium)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                }
            }
            .foregroundStyle(Palette.accentText)
            .padding(.leading, 16)
            .padding(.trailing, 12)
            .padding(.top, 12)
            .padding(.bottom, 4)

            if records.isEmpty {
                Text(tr("profile_no_records"))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 14)
            } else {
                let all = cells
                let rows = stride(from: 0, to: all.count, by: 2).map { Array(all[$0 ..< min($0 + 2, all.count)]) }
                ForEach(Array(rows.enumerated()), id: \.offset) { index, pair in
                    if index > 0 { Hairline().padding(.horizontal, 16) }
                    HStack(alignment: .top, spacing: 0) {
                        ForEach(pair, id: \.self) { cell in
                            RecordCell(label: cell.label, value: cell.value, caption: cell.caption)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        if pair.count == 1 { Spacer().frame(maxWidth: .infinity) }
                    }
                    .padding(.horizontal, 16)
                }
                Spacer().frame(height: 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: Radius.panel).fill(Palette.surface))
        .overlay(RoundedRectangle(cornerRadius: Radius.panel).stroke(Palette.border, lineWidth: 1))
        .contentShape(RoundedRectangle(cornerRadius: Radius.panel))
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }
}

/// A label over a figure whose unit is set smaller and muted: "Fastest 5 km" over "24:13".
private struct RecordCell: View {
    let label: String
    let value: String
    let caption: String?

    var body: some View {
        let parts = splitUnit(value)
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: label)
                .font(KondisFont.labelMedium)
                .foregroundStyle(Palette.textMuted)
                .lineLimit(1)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(verbatim: parts.number)
                    .font(KondisFont.custom(22, .semibold, relativeTo: .title2))
                    .foregroundStyle(Palette.text)
                if let unit = parts.unit {
                    Text(verbatim: unit)
                        .font(KondisFont.labelLarge)
                        .foregroundStyle(Palette.textMuted)
                }
            }
            .lineLimit(1)
            if let caption {
                Text(verbatim: caption)
                    .font(KondisFont.labelSmall)
                    .foregroundStyle(Palette.textMuted)
            }
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Log

private struct MonthHeader: View {
    let month: YearMonth
    let totals: MonthTotals?
    let units: UnitSystem

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: formatMonth(month))
                .font(KondisFont.titleMedium)
                .foregroundStyle(Palette.text)
                .padding(.horizontal, 20)
                .padding(.vertical, 6)
            if let totals {
                Text(verbatim: monthTotalsLine(totals, units: units, translate: profileTranslate))
                    .font(KondisFont.bodySmall)
                    .monospacedDigit()
                    .foregroundStyle(Palette.textMuted)
                    .padding(.horizontal, 20)
                    .padding(.bottom, 8)
            }
            Hairline()
        }
        .padding(.top, 20)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// The widths of the row's three figure columns, so a month reads down each column whatever the sport.
private let columnWidths: [CGFloat] = [84, 76, 96]

/// One activity on one dense row: the day, the sport, the name and three figures in fixed columns.
private struct LogRow: View {
    let activity: Activity
    let units: UnitSystem

    var body: some View {
        let start = activity.localStart()
        let records = activity.logRecordCount
        NavigationLink(value: Route.activity(id: activity.id)) {
            VStack(spacing: 0) {
                HStack(alignment: .top, spacing: 0) {
                    VStack(spacing: 0) {
                        Text(verbatim: start.map { formatWeekdayShort($0) } ?? "")
                            .font(KondisFont.labelSmall)
                            .foregroundStyle(Palette.textMuted)
                            .lineLimit(1)
                        Text(verbatim: start.map { String($0.day) } ?? "")
                            .font(KondisFont.titleMedium)
                            .monospacedDigit()
                            .foregroundStyle(Palette.text)
                    }
                    .frame(width: 34)

                    SportIcon(sport: activity.sport)
                        .foregroundStyle(Palette.textMuted)
                        .frame(width: 22, height: 22)
                        .padding(.leading, 10)
                        .padding(.top, 2)

                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 6) {
                            Text(verbatim: activity.displayName)
                                .font(KondisFont.titleSmall)
                                .foregroundStyle(Palette.text)
                                .lineLimit(1)
                            if records > 0 { RecordCount(count: records) }
                        }
                        HStack(spacing: 0) {
                            let columns = logColumns(activity, units: units, translate: profileTranslate)
                            ForEach(Array(columns.enumerated()), id: \.offset) { index, value in
                                Text(verbatim: value)
                                    .font(KondisFont.bodyMedium)
                                    .monospacedDigit()
                                    .foregroundStyle(Palette.text)
                                    .lineLimit(1)
                                    .frame(width: columnWidths[min(index, columnWidths.count - 1)], alignment: .leading)
                            }
                        }
                        .padding(.top, 3)
                        if let strength = activity.strength, let top = activity.heaviestTopSet {
                            let weight = weightIn(top.weightKg, strength.weightUnit ?? units.weightUnit)
                            Text(verbatim: "\(top.exerciseName) \(tr("strength_weight_times_reps", weight, top.reps))")
                                .font(KondisFont.bodySmall)
                                .monospacedDigit()
                                .foregroundStyle(Palette.textMuted)
                                .lineLimit(1)
                                .padding(.top, 1)
                        }
                    }
                    .padding(.leading, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                Hairline().padding(.leading, 92)
            }
            .background(Palette.page)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("profile-log-\(activity.id)")
    }
}

private struct RecordCount: View {
    let count: Int

    var body: some View {
        HStack(spacing: 2) {
            Image(systemName: "trophy.fill")
                .font(.system(size: 12))
            Text(verbatim: String(count))
                .font(KondisFont.labelSmall)
                .monospacedDigit()
        }
        .foregroundStyle(Palette.medalGold)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(count == 1 ? tr("profile_records_count_one") : tr("profile_records_count", count))
    }
}

// MARK: - Shared bits

/// The app's `tr` in the shape KondisCore's profile formatting takes.
private nonisolated func profileTranslate(_ key: String, _ arguments: [String]) -> String {
    AppTranslations.shared.string(key, arguments)
}

private struct ProfileLoading: View {
    var body: some View {
        ProgressView()
            .frame(maxWidth: .infinity)
            .padding(24)
    }
}

private struct ProfileMessage: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: title)
                .font(KondisFont.titleMedium)
                .foregroundStyle(Palette.text)
            Text(verbatim: detail)
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.textMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.vertical, 28)
    }
}

/// A translated message in the danger color with its untranslated reason below, as Android's ActionErrorText.
private struct ProfileErrorText: View {
    let message: String
    let reason: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: message)
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.danger)
            if let reason {
                Text(tr("error_reason", reason))
                    .font(KondisFont.bodySmall)
                    .foregroundStyle(Palette.textMuted)
            }
        }
    }
}
