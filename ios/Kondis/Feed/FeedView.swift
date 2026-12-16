import KondisCore
import SwiftUI

/// Home: the activities of the signed-in person and the people they follow, newest first, with the strength
/// workouts others are lifting right now on top. Searchable, pull to refresh, and the next page loads as the
/// end comes into view.
struct FeedView: View {
    @Environment(AppModel.self) private var app
    @State private var model = FeedModel()

    var body: some View {
        let activities = model.activities
        ScrollView {
            LazyVStack(spacing: 12) {
                if model.isInitialLoading(activities) {
                    ProgressView()
                        .frame(maxWidth: .infinity, minHeight: 320)
                } else {
                    if let error = model.error { errorRow(error) }
                    if activities.isEmpty, !model.refreshing { emptyState }
                }
                ForEach(model.liveStrength, id: \.id) { live in
                    if let progress = live.strength {
                        FeedLiveStrengthCard(activity: live, progress: progress)
                    }
                }
                ForEach(Array(activities.enumerated()), id: \.element.id) { index, activity in
                    ActivityCard(activity: activity, units: app.units)
                        .accessibilityIdentifier("activity-card-\(activity.id)")
                        .onAppear {
                            if index >= activities.count - 3 { Task { await model.loadMore() } }
                        }
                }
                if model.loadingMore {
                    ProgressView().padding(.vertical, 12)
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 12)
            .padding(.bottom, 24)
            .accessibilityIdentifier("activities-list")
        }
        .background(Palette.page.ignoresSafeArea())
        .accessibilityIdentifier("activities-feed")
        .refreshable { await model.refresh() }
        .searchable(text: $model.search, prompt: tr("search_activities"))
        .autocorrectionDisabled()
        .navigationTitle(tr("app_name"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Palette.page, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                HStack(spacing: 8) {
                    Text(verbatim: kondisLogo).font(.system(size: 20))
                    Text(tr("app_name")).font(KondisFont.titleLarge)
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
            }
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink(value: Route.people) {
                    Image(systemName: "person.badge.plus")
                }
                .accessibilityLabel(tr("find_people"))
                .accessibilityIdentifier("find-people")
            }
        }
        .task { await model.start() }
        .task(id: model.search) { await model.searchChanged() }
        .task { await model.watchLiveStrength() }
    }

    private func errorRow(_ error: ActionError) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "icloud.slash")
                .foregroundStyle(Palette.danger)
                .accessibilityHidden(true)
            ActionErrorText(error: error)
            Button(tr("retry")) { Task { await model.refresh() } }
                .font(KondisFont.labelLarge)
                .accessibilityIdentifier("feed-retry")
        }
        .padding(.vertical, 4)
    }

    private var emptyState: some View {
        let searching = !model.search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return ContentUnavailableView(
            searching ? tr("no_matching_activities") : tr("nothing_to_see"),
            systemImage: searching ? "magnifyingglass" : "figure.run",
            description: Text(searching ? tr("try_different_name_or_sport") : tr("record_a_activity"))
        )
        .padding(.vertical, 72)
    }
}

/// Someone else's strength workout in progress: what it is, how long it has run, the last set, a dot per set
/// (gold for a record, filled when done), and how far along it is. Opens the live workout.
struct FeedLiveStrengthCard: View {
    let activity: StrengthLiveActivity
    let progress: StrengthLiveProgress

    var body: some View {
        NavigationLink(value: Route.liveStrength(workoutId: progress.workoutId)) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(progress.workoutName)
                            .font(KondisFont.titleLarge)
                            .foregroundStyle(Palette.text)
                        Text(verbatim: statusLine)
                            .font(KondisFont.bodyMedium)
                            .foregroundStyle(Palette.textMuted)
                    }
                    Spacer(minLength: 8)
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        Text(verbatim: FeedFormat.clock(FeedFormat.liveElapsed(
                            startedAt: activity.startedAt,
                            pausedAt: progress.pausedAt,
                            pausedSeconds: progress.pausedSeconds,
                            now: context.date
                        )))
                        .font(KondisFont.titleMedium)
                        .monospacedDigit()
                        .foregroundStyle(Palette.text)
                    }
                }
                if let set = progress.lastSet {
                    Text(verbatim: FeedFormat.liveSet(
                        exerciseName: set.exerciseName,
                        weightKg: set.weightKg,
                        unit: set.enteredUnit,
                        reps: set.reps,
                        repsUnit: tr("strength_reps_unit")
                    ))
                    .font(KondisFont.labelLarge)
                    .foregroundStyle(Palette.text)
                }
                if !progress.exercises.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 9) {
                            ForEach(Array(progress.exercises.enumerated()), id: \.offset) { _, exercise in
                                HStack(spacing: 3) {
                                    ForEach(Array(exercise.marks.enumerated()), id: \.offset) { _, mark in
                                        markDot(mark)
                                    }
                                }
                            }
                        }
                    }
                    .accessibilityHidden(true)
                }
                Text(tr("strength_set_progress", progress.setsDone, progress.setsPlanned))
                    .font(KondisFont.bodySmall)
                    .foregroundStyle(Palette.textMuted)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .kondisPanelBackground()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("live-strength-\(activity.id)")
    }

    private var statusLine: String {
        let status = tr(activity.status == "paused" ? "paused" : "strength_lifting_now")
        return [activity.athlete?.name, status].compactMap { $0 }.joined(separator: " · ")
    }

    private func markDot(_ mark: String) -> some View {
        let color = switch mark {
        case "record": Palette.medalGold
        case "done": Palette.textMuted
        default: Palette.borderStrong
        }
        return Circle()
            .fill(mark == "open" ? Color.clear : color)
            .overlay(Circle().strokeBorder(color, lineWidth: 1))
            .frame(width: 9, height: 9)
    }
}
