import KondisCore
import SwiftUI

/// An activity in a list: who, what and when, its key figures, the lifts of a strength workout, the route map
/// and photos, its best achievement, and likes and comments. Tapping it opens the activity; the heart likes it
/// (through [ActivityRepository], which updates the cached feed) unless [onLike] takes over.
struct ActivityCard: View {
    let activity: Activity
    let units: UnitSystem
    var onLike: (() -> Void)?

    @Environment(Navigator.self) private var navigator
    /// The like as tapped, shown until the activity passed in catches up.
    @State private var like: (liked: Bool, count: Int)?
    @State private var liking = false
    @State private var likeError: ActionError?

    init(activity: Activity, units: UnitSystem, onLike: (() -> Void)? = nil) {
        self.activity = activity
        self.units = units
        self.onLike = onLike
    }

    private var viewerLiked: Bool { like?.liked ?? activity.viewerLiked }
    private var likeCount: Int { like?.count ?? activity.likeCount }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            NavigationLink(value: Route.activity(id: activity.id)) {
                VStack(alignment: .leading, spacing: 0) {
                    header
                    if let description = activity.description,
                       !description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text(description)
                            .font(KondisFont.bodyLarge)
                            .foregroundStyle(Palette.text)
                            .lineLimit(3)
                            .padding(.horizontal, 16)
                            .padding(.top, 12)
                    }
                    Hairline().padding(.top, 16)
                    StatStrip(
                        stats: activityCardStats(activity, units: units).map { StatItem(tr($0.labelKey), $0.value) },
                        valueSize: 22,
                        horizontalPadding: 14
                    )
                    if let strength = activity.strength, !strength.exercises.isEmpty {
                        WorkoutLifts(summary: strength, units: units)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("activity-card-open-\(activity.id)")

            ActivityCardVisualPager(activity: activity) {
                navigator.push(.activity(id: activity.id))
            }
            banner
            Hairline()
            footer
        }
        .kondisPanelBackground()
        .onChange(of: activity.viewerLiked) { like = nil }
        .onChange(of: activity.likeCount) { like = nil }
        .actionErrorAlert($likeError)
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 12) {
            UserAvatar(name: activity.athlete?.name ?? activity.displayName, avatarPath: activity.athlete?.avatarUrl)
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: 0) {
                    Text(activity.displayName)
                        .font(KondisFont.titleLarge)
                        .foregroundStyle(Palette.text)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    AchievementBadges(activity: activity)
                }
                if let athlete = activity.athlete?.name, !athlete.isEmpty {
                    Text(athlete)
                        .font(KondisFont.titleSmall)
                        .foregroundStyle(Palette.text)
                        .padding(.top, 2)
                }
                HStack(spacing: 6) {
                    Text(verbatim: dateText)
                    SportIcon(sport: activity.sport).font(.system(size: 13))
                }
                .font(KondisFont.bodySmall)
                .foregroundStyle(Palette.textMuted)
                .padding(.top, 2)
                if !activity.tags.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(activity.tags, id: \.self) { TagChip(tagLabel($0)) }
                        }
                    }
                    .padding(.top, 8)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.top, 16)
    }

    private var dateText: String {
        switch feedDate(activity.startedAt) {
        case let .today(time): "\(tr("today")) \(time)"
        case let .yesterday(time): "\(tr("yesterday")) \(time)"
        case let .other(text): text
        }
    }

    /// The best effort's banner, or for a strength workout its most notable lift.
    @ViewBuilder
    private var banner: some View {
        if let effort = activity.personalRecord() {
            Hairline()
            HStack(spacing: 12) {
                AchievementMedal(rank: effort.overallRank, showRank: true)
                Text(verbatim: achievementText(effort))
                    .font(KondisFont.titleSmall)
                    .foregroundStyle(Palette.text)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .accessibilityElement(children: .combine)
        } else if let strength = activity.strength, let featured = strengthBanner(summary: strength, units: units) {
            Hairline()
            HStack(spacing: 12) {
                // A year's best has no all-time rank to print, so its medal carries only a 2 or a 3.
                AchievementMedal(
                    rank: featured.rank,
                    showRank: featured.record || featured.rank > 1
                )
                Text(featured.text)
                    .font(KondisFont.titleSmall)
                    .foregroundStyle(Palette.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if featured.more > 0 {
                    Text(tr("strength_achievement_more", featured.more))
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(Palette.textMuted)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .accessibilityElement(children: .combine)
        }
    }

    private var footer: some View {
        HStack(spacing: 0) {
            Button(action: toggleLike) {
                HStack(spacing: 8) {
                    Image(systemName: viewerLiked ? "heart.fill" : "heart")
                        .font(.system(size: 18))
                        .foregroundStyle(viewerLiked ? Palette.like : Palette.textMuted)
                        .contentTransition(.symbolEffect(.replace))
                    Text(verbatim: String(likeCount))
                        .font(KondisFont.labelLarge)
                        .foregroundStyle(Palette.textMuted)
                        .contentTransition(.numericText())
                }
                .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(liking)
            .sensoryFeedback(.selection, trigger: viewerLiked)
            .accessibilityLabel(viewerLiked ? tr("unlike_activity") : tr("like_activity"))
            .accessibilityValue(tr("likes", likeCount))
            .accessibilityIdentifier("like-\(activity.id)")

            NavigationLink(value: Route.discussion(activityId: activity.id)) {
                HStack(spacing: 8) {
                    Image(systemName: "bubble.left")
                        .font(.system(size: 17))
                    Text(verbatim: String(activity.commentCount))
                        .font(KondisFont.labelLarge)
                }
                .foregroundStyle(Palette.textMuted)
                .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.leading, 18)
            .accessibilityLabel(tr("comments_count", activity.commentCount))
            .accessibilityIdentifier("comments-\(activity.id)")

            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
    }

    private func toggleLike() {
        if let onLike {
            onLike()
            return
        }
        guard !liking else { return }
        let liked = !viewerLiked
        let before = like
        withAnimation { like = (liked, max(0, likeCount + (liked ? 1 : -1))) }
        liking = true
        Task {
            defer { liking = false }
            do {
                let state = try await ActivityRepository.shared.setLiked(id: activity.id, liked: liked)
                like = (state.liked, state.likeCount)
            } catch {
                withAnimation { like = before }
                guard !isCancellation(error) else { return }
                logFailure("Could not change the like", error)
                likeError = error.toActionError("could_not_update_like")
            }
        }
    }
}

/// The route map and the photos, side by side to swipe through, with dots when there is more than one.
/// Tapping a page calls [onOpen].
struct ActivityCardVisualPager: View {
    let activity: Activity
    var onOpen: () -> Void = {}

    @State private var page = 0

    init(activity: Activity, onOpen: @escaping () -> Void = {}) {
        self.activity = activity
        self.onOpen = onOpen
    }

    var body: some View {
        let visuals = cardVisuals(activity)
        if !visuals.isEmpty {
            Hairline()
            ZStack(alignment: .bottom) {
                TabView(selection: $page) {
                    ForEach(Array(visuals.enumerated()), id: \.element.id) { index, visual in
                        visualView(visual)
                            .contentShape(Rectangle())
                            .onTapGesture(perform: onOpen)
                            .tag(index)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                if visuals.count > 1 {
                    HStack(spacing: 4) {
                        ForEach(0 ..< visuals.count, id: \.self) { index in
                            RoundedRectangle(cornerRadius: 3)
                                .fill(index == page ? Palette.accent : Palette.borderStrong)
                                .frame(width: index == page ? 14 : 5, height: 5)
                        }
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 5)
                    .background(Capsule().fill(Palette.surface.opacity(0.9)))
                    .padding(.bottom, 10)
                    .animation(.easeInOut(duration: 0.2), value: page)
                    .accessibilityHidden(true)
                }
            }
            .frame(height: 200)
            .clipped()
        }
    }

    @ViewBuilder
    private func visualView(_ visual: CardVisual) -> some View {
        switch visual {
        case .map:
            if let track = activity.track {
                StaticRoutePreview(track: track)
            }
        case let .image(image):
            ActivityImageSlide(image: image, roundedCorners: false)
        }
    }
}
