import KondisCore
import SwiftUI

// Medals for best efforts and records. The rules (which efforts earn a badge, what the banner says) are in
// KondisCore's Feed/Achievements.swift.

/// The medal: a ribbon over a disc with a star notch, drawn in [tint] on a 24-point grid.
struct MedalIcon: View {
    let tint: Color
    var contentDescription: String?

    init(tint: Color, contentDescription: String? = nil) {
        self.tint = tint
        self.contentDescription = contentDescription
    }

    var body: some View {
        let tint = tint
        Canvas { context, size in
            let scale = min(size.width / 24, size.height / 24)
            let offset = CGPoint(x: (size.width - 24 * scale) / 2, y: (size.height - 24 * scale) / 2)
            context.stroke(
                medalPath(scale: scale, offset: offset),
                with: .color(tint),
                style: StrokeStyle(lineWidth: 1.9 * scale, lineCap: .round, lineJoin: .round)
            )
        }
        .accessibilityElement()
        .accessibilityLabel(contentDescription ?? "")
        .accessibilityHidden(contentDescription == nil)
    }
}

/// The medal outline in a 24-point square, scaled and moved into place.
nonisolated func medalPath(scale: CGFloat, offset: CGPoint) -> Path {
    func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
        CGPoint(x: offset.x + x * scale, y: offset.y + y * scale)
    }
    var path = Path()
    // Ribbon.
    path.move(to: point(7.21, 15))
    path.addLine(to: point(2.66, 7.14))
    path.addQuadCurve(to: point(4.3, 4), control: point(2, 6))
    path.addLine(to: point(19.7, 4))
    path.addQuadCurve(to: point(21.34, 7.14), control: point(22, 6))
    path.addLine(to: point(16.79, 15))
    // Ribbon folds.
    path.move(to: point(11, 12))
    path.addLine(to: point(5.12, 2.2))
    path.move(to: point(13, 12))
    path.addLine(to: point(18.88, 2.2))
    // Disc.
    path.addEllipse(in: CGRect(origin: point(6, 10), size: CGSize(width: 12 * scale, height: 12 * scale)))
    // Notch.
    path.move(to: point(12, 18))
    path.addLine(to: point(12, 14))
    path.move(to: point(9.5, 16))
    path.addLine(to: point(12, 14))
    path.addLine(to: point(14.5, 16))
    return path
}

/// Gold for a record, silver for a second place, bronze for a third.
func achievementColor(_ rank: Int) -> Color {
    switch rank {
    case 2: Palette.medalSilver
    case 3: Palette.medalBronze
    default: Palette.medalGold
    }
}

/// The small medal next to an activity's title.
struct AchievementBadge: View {
    let effort: BestEffortSummary
    let year: Int

    var body: some View {
        let label = bestEffortLabel(effort.type)
        let rank = BestEffortText.rankText(overallRank: effort.overallRank, yearRank: effort.yearRank, year: year)
            .map { tr($0.key, $0.arguments.first ?? "") }
        MedalIcon(
            tint: achievementColor(achievementRank(effort)),
            contentDescription: rank.map { tr("achievement_badge_description", label, $0) } ?? label
        )
        .frame(width: 22, height: 24)
    }
}

/// The large medal of a card's banner, with "PR" or the rank inside when [showRank].
struct AchievementMedal: View {
    let rank: Int
    let showRank: Bool

    var body: some View {
        ZStack {
            MedalIcon(tint: achievementColor(rank)).frame(width: 34, height: 38)
            if showRank {
                Text(verbatim: rank == 1 ? "PR" : String(rank))
                    .font(KondisFont.custom(12, .bold, relativeTo: .caption))
                    .foregroundStyle(achievementColor(rank))
                    // The disc sits low in the medal.
                    .offset(y: 5)
            }
        }
        .accessibilityHidden(true)
    }
}

/// The medals next to an activity's title: one per distinct rank, and the total when they do not show it all.
struct AchievementBadges: View {
    let activity: Activity

    var body: some View {
        let efforts = activity.topBestEfforts ?? []
        let visible = distinctAchievementEfforts(efforts)
        if !visible.isEmpty {
            HStack(spacing: 2) {
                ForEach(Array(visible.enumerated()), id: \.offset) { _, effort in
                    AchievementBadge(effort: effort, year: activity.localStart()?.year ?? 0)
                }
                if let count = activity.achievementCount, shouldShowAchievementCount(count, efforts) {
                    Text(verbatim: String(count))
                        .font(KondisFont.labelMedium)
                        .foregroundStyle(Palette.textMuted)
                        .padding(.leading, 2)
                }
            }
            .padding(.leading, 6)
        }
    }
}
