import Charts
import KondisCore
import SwiftUI

// The parts of the activity detail screen, as the Android client's ActivityDetailScreen draws them.

/// Translated names and figures the detail screens share.
enum DetailText {
    /// A best effort's name from the catalog's `effort_<type>` keys, or the English name for a type it does
    /// not know yet.
    static func effortLabel(_ type: String) -> String {
        let key = BestEffortText.labelKey(type)
        return AppTranslations.shared.has(key) ? tr(key) : BestEffortText.englishLabel(type)
    }

    /// A power effort's window alone ("5 min"), for the power table's first column.
    static func powerWindow(_ type: String) -> String {
        guard let window = BestEffortText.powerDuration(type) else { return effortLabel(type) }
        return tr(BestEffortText.powerDurationKey(window.unit), window.amount)
    }

    static func medalColor(_ rank: Int) -> Color {
        switch rank {
        case 2: Palette.medalSilver
        case 3: Palette.medalBronze
        default: Palette.medalGold
        }
    }
}

/// A heading between sections, with an optional eyebrow above it.
struct DetailSectionTitle: View {
    let eyebrow: String?
    let title: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let eyebrow, !eyebrow.isEmpty {
                Text(eyebrow).font(KondisFont.labelMedium).foregroundStyle(Palette.accentText)
            }
            Text(title).font(KondisFont.headlineSmall).foregroundStyle(Palette.text)
                .accessibilityAddTraits(.isHeader)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.top, 30)
        .padding(.bottom, 12)
    }
}

/// The athlete, when and what, the activity's name and its tags.
struct DetailTitleBlock: View {
    let activity: ActivityDetail
    let onAthlete: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                if let athlete = activity.athlete { onAthlete(athlete.id) }
            } label: {
                HStack(spacing: 12) {
                    UserAvatar(name: activity.athlete?.name ?? activity.summary().displayName, avatarPath: activity.athlete?.avatarUrl)
                    VStack(alignment: .leading, spacing: 2) {
                        if let name = activity.athlete?.name, !name.isEmpty {
                            Text(verbatim: name).font(KondisFont.titleSmall).foregroundStyle(Palette.text)
                        }
                        HStack(spacing: 6) {
                            Text(verbatim: formatDateTime(activity.startedAt))
                                .font(KondisFont.bodySmall)
                                .foregroundStyle(Palette.textMuted)
                            SportIcon(sport: activity.sport)
                                .frame(width: 15, height: 15)
                                .foregroundStyle(Palette.textMuted)
                                .accessibilityLabel(sportLabel(activity.sport))
                        }
                    }
                }
            }
            .buttonStyle(.plain)
            .disabled(activity.athlete == nil)
            .accessibilityIdentifier("activity-athlete")

            Text(verbatim: activity.summary().displayName)
                .font(KondisFont.headlineMedium)
                .foregroundStyle(Palette.text)
                .padding(.top, 16)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("activity-title")

            if !activity.tags.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(activity.tags, id: \.self) { tag in TagChip(text: tagLabel(tag)) }
                    }
                }
                .padding(.top, 10)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.top, 18)
        .padding(.bottom, 20)
    }
}

/// The figures under the title: three for a strength workout, two rows of three for anything else.
struct DetailStats: View {
    let activity: ActivityDetail
    let units: UnitSystem

    var body: some View {
        let metrics = activity.metrics
        VStack(spacing: 0) {
            Hairline()
            if let strength = activity.strength {
                strip([
                    StatItem(label: tr("strength_duration"), value: formatDuration(Double(strength.durationSeconds))),
                    StatItem(label: tr("strength_sets"), value: String(strength.workingSets)),
                    StatItem(
                        label: tr("strength_volume"),
                        value: weightIn(strength.volumeKg, strength.weightUnit ?? units.weightUnit)
                    ),
                ])
            } else {
                strip([
                    StatItem(label: tr("distance"), value: formatDistance(metrics?.distance, units: units)),
                    ActivityDetailRules.isRun(activity.sport)
                        ? StatItem(label: tr("pace"), value: formatPace(metrics?.avgSpeed, units: units))
                        : StatItem(label: tr("average_speed"), value: formatSpeed(metrics?.avgSpeed, units: units)),
                    StatItem(label: tr("moving_time"), value: formatDuration(metrics?.movingTime ?? metrics?.elapsedTime)),
                ])
                Hairline()
                strip([
                    StatItem(label: tr("elevation"), value: formatElevation(metrics?.elevationGain, units: units)),
                    StatItem(label: tr("average_heart_rate"), value: BestEffortText.heartRate(metrics?.avgHr)),
                    StatItem(label: tr("calories"), value: metrics?.calories.map { "\(Int($0)) kcal" } ?? "—"),
                ])
            }
            Hairline()
        }
        .background(Palette.surface)
    }

    private func strip(_ stats: [StatItem]) -> some View {
        StatStrip(stats: stats, valueSize: 22, horizontalPadding: 14, edgePadding: 20)
    }
}

/// The like button and the way into the discussion, with their counts.
struct DetailSocialSection: View {
    let activity: ActivityDetail
    let liking: Bool
    let onLike: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: onLike) {
                Image(systemName: activity.viewerLiked ? "heart.fill" : "heart")
                    .font(.system(size: 20))
                    .foregroundStyle(activity.viewerLiked ? Palette.like : Palette.textMuted)
                    .frame(width: 44, height: 44)
            }
            .disabled(liking)
            .accessibilityLabel(tr(activity.viewerLiked ? "unlike_activity" : "like_activity"))
            .accessibilityIdentifier("activity-like")
            Text(verbatim: String(activity.likeCount))
                .foregroundStyle(Palette.textMuted)
                .accessibilityIdentifier("activity-like-count")

            NavigationLink(value: Route.discussion(activityId: activity.id)) {
                HStack(spacing: 4) {
                    Image(systemName: "bubble.left")
                        .font(.system(size: 19))
                        .frame(width: 44, height: 44)
                    Text(verbatim: String(activity.commentCount))
                }
                .foregroundStyle(Palette.textMuted)
            }
            .padding(.leading, 12)
            .accessibilityLabel(tr("comments_count", activity.commentCount))
            .accessibilityIdentifier("activity-discussion")
            Spacer()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }
}

/// The way to every activity on the same route.
struct RepeatedRouteCard: View {
    let activityId: String
    let count: Int

    var body: some View {
        NavigationLink(value: Route.matchedRoutes(activityId: activityId)) {
            HStack(spacing: 14) {
                Image(systemName: "map")
                    .font(.system(size: 28))
                    .foregroundStyle(Palette.accentText)
                    .frame(width: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(tr(count == 1 ? "activity_on_route" : "activities_on_route", count))
                        .font(KondisFont.titleLarge)
                        .foregroundStyle(Palette.text)
                    Text(tr("compare_matched_efforts"))
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(Palette.textMuted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").foregroundStyle(Palette.accentText)
            }
            .padding(18)
            .kondisPanelBackground()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .accessibilityIdentifier("activity-matched-routes")
    }
}

/// Distance and time best efforts, each leading to its history, with the medals it earned.
struct BestEffortsTable: View {
    let efforts: [BestEffort]
    let sport: String
    let units: UnitSystem
    let excludedFromRankings: Bool
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        let cycling = ActivityDetailRules.isCycling(sport)
        let hasHeartRate = efforts.contains { $0.avgHr != nil }
        let anyMedal = !excludedFromRankings && efforts.contains { BestEffortText.achievementRank($0) != nil }
        VStack(spacing: 0) {
            ForEach(Array(efforts.enumerated()), id: \.offset) { index, effort in
                if index > 0 { Hairline() }
                let rank = excludedFromRankings ? nil : BestEffortText.achievementRank(effort)
                NavigationLink(value: Route.bestEfforts(sport: ActivityDetailRules.bestEffortSport(for: sport), type: effort.type)) {
                    HStack(alignment: .top, spacing: 8) {
                        if let rank {
                            MedalIcon(tint: DetailText.medalColor(rank)).frame(width: 34, height: 38)
                        } else if anyMedal {
                            Color.clear.frame(width: 34, height: 38)
                        }
                        VStack(alignment: .leading, spacing: 3) {
                            Text(DetailText.effortLabel(effort.type))
                                .font(KondisFont.titleSmall)
                                .foregroundStyle(Palette.text)
                            HStack(spacing: 18) {
                                Text(verbatim: formatDuration(effort.elapsedTime))
                                Text(verbatim: BestEffortText.rate(
                                    distance: effort.distance, elapsedTime: effort.elapsedTime, cycling: cycling, units: units
                                ))
                                if sizeClass != .compact {
                                    Text(verbatim: formatElevation(effort.elevationChange, units: units))
                                }
                                if hasHeartRate { Text(verbatim: BestEffortText.heartRate(effort.avgHr)) }
                            }
                            .font(KondisFont.bodyMedium)
                            .foregroundStyle(Palette.text)
                            if rank != nil, let text = BestEffortText.achievementText(effort) {
                                Text(tr(text.key, text.arguments.first ?? ""))
                                    .font(KondisFont.bodyLarge)
                                    .foregroundStyle(Palette.textMuted)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.right")
                            .font(.footnote)
                            .foregroundStyle(Palette.textMuted)
                            .padding(.top, 4)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("best-effort-\(effort.type)")
            }
        }
        .kondisPanelBackground()
        .padding(.horizontal, 16)
    }
}

/// Power best efforts: the window, the watts and the climb, with medals.
struct PowerBestEffortsTable: View {
    let efforts: [BestEffort]
    let units: UnitSystem
    let excludedFromRankings: Bool

    var body: some View {
        Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 0) {
            GridRow {
                Color.clear.frame(width: 34, height: 1)
                DetailTableCell(text: tr("time"), header: true)
                DetailTableCell(text: tr("power"), header: true)
                DetailTableCell(text: tr("elevation_short"), header: true)
            }
            ForEach(Array(efforts.enumerated()), id: \.offset) { _, effort in
                Hairline()
                GridRow {
                    if let rank = excludedFromRankings ? nil : BestEffortText.achievementRank(effort) {
                        MedalIcon(tint: DetailText.medalColor(rank)).frame(width: 34, height: 38)
                    } else {
                        Color.clear.frame(width: 34, height: 38)
                    }
                    DetailTableCell(text: DetailText.powerWindow(effort.type))
                    DetailTableCell(text: BestEffortText.watts(effort.value))
                    DetailTableCell(text: formatElevation(effort.elevationChange, units: units))
                }
            }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .kondisPanelBackground()
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("power_best_efforts"))
        .accessibilityIdentifier("power-best-efforts")
    }
}

/// A row per kilometre or mile: its pace, heart rate and climb.
struct SplitsTable: View {
    let analysis: ActivityAnalysis?
    let units: UnitSystem

    var body: some View {
        let split = ActivitySplits.segments(analysis, units: units)
        let rows = ActivitySplits.rows(split.segments, unit: split.unit, units: units, cycling: false)
        let hasHeartRate = split.segments.contains { $0.avgHr != nil }
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 0) {
            GridRow {
                DetailTableCell(text: tr(split.unit == .mile ? "mile_abbreviation" : "kilometre_abbreviation"), header: true)
                DetailTableCell(text: tr("pace"), header: true)
                if hasHeartRate { DetailTableCell(text: tr("heart_rate_column"), header: true) }
                DetailTableCell(text: tr("elevation_short"), header: true)
            }
            ForEach(rows) { row in
                Hairline()
                GridRow {
                    DetailTableCell(text: row.label, header: true)
                    DetailTableCell(text: row.rate)
                    if hasHeartRate { DetailTableCell(text: row.heartRate) }
                    DetailTableCell(text: row.elevation)
                }
            }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .kondisPanelBackground()
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("activity_kilometre_splits"))
        .accessibilityIdentifier("activity-splits")
    }

    static func hasSplits(_ analysis: ActivityAnalysis?, units: UnitSystem) -> Bool {
        !ActivitySplits.segments(analysis, units: units).segments.isEmpty
    }
}

/// One cell of a detail table; headings and row labels are bold.
struct DetailTableCell: View {
    let text: String
    var header = false

    var body: some View {
        Text(verbatim: text)
            .font(header ? KondisFont.titleSmall : KondisFont.bodyMedium)
            .foregroundStyle(Palette.text)
            .padding(.vertical, 13)
    }
}

/// Altitude over distance, from the analysis profile.
struct ElevationProfileChart: View {
    let data: ElevationChartData

    var body: some View {
        Chart(data.points) { point in
            AreaMark(
                x: .value(tr("distance"), point.distance),
                yStart: .value(tr("elevation"), data.altitudeDomain.lowerBound),
                yEnd: .value(tr("elevation"), point.altitude)
            )
            .foregroundStyle(Palette.accent.opacity(0.18))
            LineMark(x: .value(tr("distance"), point.distance), y: .value(tr("elevation"), point.altitude))
                .foregroundStyle(Palette.route)
                .lineStyle(StrokeStyle(lineWidth: 2))
        }
        .chartXScale(domain: 0 ... max(data.totalDistance, 0.01))
        .chartYScale(domain: data.altitudeDomain)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) { value in
                AxisGridLine().foregroundStyle(Palette.border)
                AxisValueLabel {
                    if let distance = value.as(Double.self) {
                        Text(verbatim: "\(Self.number(distance)) \(data.distanceUnit)")
                    }
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { value in
                AxisGridLine().foregroundStyle(Palette.border)
                AxisValueLabel {
                    if let altitude = value.as(Double.self) {
                        Text(verbatim: "\(Int(altitude.rounded())) \(data.altitudeUnit)")
                    }
                }
            }
        }
        .frame(height: 180)
        .padding(16)
        .kondisPanelBackground()
        .padding(.horizontal, 16)
        .accessibilityLabel(tr("elevation_by_distance"))
        .accessibilityIdentifier("activity-elevation-profile")
    }

    private static func number(_ value: Double) -> String {
        value.rounded() == value ? String(Int(value)) : String(format: "%.1f", value)
    }
}

/// The lifts of a strength workout: every logged set once they load, else the summary's lifts.
struct DetailStrengthSection: View {
    let strength: StrengthSummary
    let blocks: [StrengthViewBlock]?
    let blocksFailed: Bool
    let units: UnitSystem

    var body: some View {
        if let blocks {
            LoggedSets(blocks: blocks, summary: strength, units: units)
                .padding(.horizontal, 16)
                .padding(.vertical, 16)
        } else if blocksFailed || strength.workoutId == nil, !strength.exercises.isEmpty {
            // Without the logged sets, every lift on the card's grid.
            WorkoutLifts(summary: strength, units: units, limit: Int.max, edgePadding: 20)
                .padding(.top, 16)
        }
    }
}
