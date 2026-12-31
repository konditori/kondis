import KondisCore
import SwiftUI

/// Home: the activities of the signed-in person and the people they follow, newest first, with the recordings
/// still to upload and the strength workouts others are lifting right now on top. Searchable, pull to refresh, and
/// the next page loads as the end comes into view.
struct FeedView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @State private var model = FeedModel()
    @State private var atStart = false

    var body: some View {
        let activities = model.activities
        let queued = app.recording.queuedRecordings.filter { $0.accountKey == app.settings.accountKey }
        ScrollView {
            LazyVStack(spacing: 12) {
                if !queued.isEmpty { QueuedRecordingsCard(recordings: queued) }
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
            .onGeometryChange(for: Bool.self) { $0.frame(in: .scrollView).minY > -1 } action: { atStart = $0 }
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
        .task { await app.recording.refreshQueued() }
        // What left the queue is an activity now.
        .onChange(of: queued.count) { before, now in
            if now < before { Task { await model.refreshForNewActivity() } }
        }
        .task(id: model.search) { await model.searchChanged() }
        .task { await model.watchLiveStrength() }
        // On each visit, when the app comes back to the foreground, and when the start of the feed is scrolled to.
        .task(id: [atStart, scenePhase == .active]) {
            model.atStart = atStart
            if scenePhase == .active { model.refreshIfOld() }
        }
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

/// The finished recordings that are still to upload, or that the server has not made an activity of yet, and why
/// the server refused one.
private struct QueuedRecordingsCard: View {
    let recordings: [QueuedRecording]
    @Environment(AppModel.self) private var app
    @State private var syncing = false

    var body: some View {
        KondisPanel {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 12) {
                    Image(systemName: "icloud.and.arrow.up")
                        .font(.system(size: 20))
                        .foregroundStyle(Palette.accentText)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tr(
                            recordings.count == 1 ? "activity_waiting_to_sync" : "activities_waiting_to_sync",
                            recordings.count
                        ))
                        .font(KondisFont.titleSmall)
                        .foregroundStyle(Palette.text)
                        Text(tr("activities_saved_on_device"))
                            .font(KondisFont.bodySmall)
                            .foregroundStyle(Palette.textMuted)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if syncing {
                        ProgressView()
                    } else {
                        Button(tr("sync_now")) {
                            syncing = true
                            Task {
                                await app.recording.syncQueued()
                                syncing = false
                            }
                        }
                        .font(KondisFont.labelLarge)
                        .accessibilityIdentifier("sync-now")
                    }
                }
                ForEach(recordings) { recording in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(recording.title.isEmpty ? tr("activity") : recording.title)
                                .font(KondisFont.titleSmall)
                                .foregroundStyle(Palette.text)
                                .lineLimit(1)
                            Text(formatDateTime(recording.startedAt))
                                .font(KondisFont.bodySmall)
                                .foregroundStyle(Palette.textMuted)
                                .lineLimit(1)
                                .layoutPriority(1)
                        }
                        if let refusal = recording.refusal {
                            Text(verbatim: "\(tr("activity_import_failed")): \(refusal)")
                                .font(KondisFont.bodySmall)
                                .foregroundStyle(Palette.danger)
                        }
                    }
                }
            }
            .padding(16)
        }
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
