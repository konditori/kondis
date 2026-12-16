import KondisCore
import SwiftUI

/// An activity's comments, oldest first, with a composer at the bottom, as the Android client's
/// ActivityDiscussionScreen. Older pages load as the end of the list comes into view, and the thread
/// refreshes when someone else comments.
struct ActivityDiscussionView: View {
    let id: String
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator
    @State private var model: ActivityDetailModel
    @State private var draft = ""
    @FocusState private var composerFocused: Bool

    init(id: String) {
        self.id = id
        _model = State(initialValue: ActivityDetailModel(id: id, loadsStrengthSets: false))
    }

    var body: some View {
        ScrollViewReader { proxy in
            List {
                if let activity = model.activity {
                    DiscussionActivityHeader(activity: activity, units: app.units)
                        .listRowInsets(EdgeInsets())
                        .listRowSeparator(.hidden, edges: .top)
                }
                comments
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await model.refreshDiscussion() }
            .safeAreaInset(edge: .bottom) { composer(proxy: proxy) }
            .overlay {
                if model.activity == nil, model.loading || model.commentsLoading, model.thread.comments.isEmpty {
                    ProgressView()
                }
            }
        }
        .background(Palette.surface.ignoresSafeArea())
        .navigationTitle(tr("discussion"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .task { await model.loadComments() }
        .task { await model.observeEvents(comments: true) }
        .accessibilityIdentifier("activity-discussion")
    }

    @ViewBuilder
    private var comments: some View {
        let thread = model.thread
        if model.queuedForSync {
            Text(tr("saved_waiting_to_sync"))
                .foregroundStyle(Palette.textMuted)
                .listRowBackground(Color.clear)
        } else if !thread.loaded, model.commentsLoading {
            HStack {
                Spacer()
                ProgressView()
                Spacer()
            }
            .padding(24)
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
        } else if thread.loaded, thread.comments.isEmpty {
            Text(tr("no_comments_yet"))
                .foregroundStyle(Palette.textMuted)
                .padding(.vertical, 8)
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("discussion-empty")
        } else {
            ForEach(thread.comments) { comment in
                DiscussionComment(comment: comment) { userId in
                    navigator.openProfile(userId, accountId: app.accountId)
                }
                .id(comment.id)
                .listRowBackground(Color.clear)
            }
            if thread.hasMore {
                HStack {
                    Spacer()
                    if model.loadingMoreComments {
                        ProgressView()
                    } else {
                        Button(tr("load_more")) { Task { await model.loadMoreComments() } }
                            .accessibilityIdentifier("discussion-load-more")
                    }
                    Spacer()
                }
                .padding(.vertical, 8)
                .listRowBackground(Color.clear)
                .onAppear { Task { await model.loadMoreComments() } }
            }
        }
        if let error = model.commentError {
            ActionErrorText(error: error)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                .accessibilityIdentifier("discussion-error")
        }
    }

    private func composer(proxy: ScrollViewProxy) -> some View {
        let blank = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(spacing: 0) {
            Hairline()
            HStack(alignment: .bottom, spacing: 8) {
                TextField(tr("add_comment"), text: $draft, axis: .vertical)
                    .lineLimit(1 ... 5)
                    .focused($composerFocused)
                    .font(KondisFont.bodyLarge)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(RoundedRectangle(cornerRadius: Radius.control).fill(Palette.surface))
                    .overlay(RoundedRectangle(cornerRadius: Radius.control).stroke(Palette.borderStrong, lineWidth: 1))
                    .onChange(of: draft) { _, text in
                        if text.count > CommentThread.maxLength { draft = String(text.prefix(CommentThread.maxLength)) }
                    }
                    .accessibilityIdentifier("discussion-composer")
                Button {
                    post(proxy: proxy)
                } label: {
                    Group {
                        if model.commenting {
                            ProgressView()
                        } else {
                            Image(systemName: "paperplane.fill").font(.system(size: 18))
                        }
                    }
                    .frame(width: 44, height: 44)
                    .foregroundStyle(blank ? Palette.textMuted : Palette.accentText)
                }
                .disabled(blank || model.commenting || model.queuedForSync)
                .accessibilityLabel(tr("post"))
                .accessibilityIdentifier("discussion-post")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
        }
        .background(Palette.shell)
    }

    private func post(proxy: ScrollViewProxy) {
        let text = draft
        Task {
            guard await model.addComment(text) else { return }
            draft = ""
            if let last = model.thread.comments.last {
                withAnimation { proxy.scrollTo(last.id, anchor: .bottom) }
            }
        }
    }
}

/// The activity the discussion is about: its route, name, athlete, date, sport, distance and likes.
private struct DiscussionActivityHeader: View {
    let activity: ActivityDetail
    let units: UnitSystem

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if ActivityDetailRules.hasRoute(activity.track), let track = activity.track {
                StaticRoutePreview(track: track)
                    .frame(height: 120)
                    .frame(maxWidth: .infinity)
                    .clipped()
            }
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: activity.summary().displayName)
                    .font(KondisFont.titleLarge)
                    .foregroundStyle(Palette.text)
                HStack(spacing: 0) {
                    if let athlete = activity.athlete?.name, !athlete.isEmpty {
                        Text(verbatim: athlete)
                        Text(tr("activity_metadata_separator"))
                    }
                    Text(verbatim: Self.shortDate(activity.startedAt))
                    Text(tr("activity_metadata_separator"))
                    SportIcon(sport: activity.sport)
                        .frame(width: 15, height: 15)
                        .accessibilityLabel(sportLabel(activity.sport))
                    if activity.metrics?.distance != nil {
                        Text(verbatim: formatDistance(activity.metrics?.distance, units: units))
                            .padding(.leading, 5)
                    }
                }
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.textMuted)
                .lineLimit(1)
                HStack(spacing: 8) {
                    Image(systemName: activity.viewerLiked ? "heart.fill" : "heart")
                        .foregroundStyle(activity.viewerLiked ? Palette.like : Palette.textMuted)
                    Text(verbatim: String(activity.likeCount))
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(Palette.text)
                }
                .padding(.top, 4)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(tr("likes", activity.likeCount))
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
        }
    }

    /// The day only, in the locale's short form, as the Android header writes "8/12/26".
    private static func shortDate(_ instant: String) -> String {
        guard let date = KondisDate.parse(instant) else { return formatDateTime(instant) }
        return date.formatted(date: .numeric, time: .omitted)
    }
}

/// One comment: who wrote it, when, and what.
private struct DiscussionComment: View {
    let comment: KondisCore.Comment
    let onAuthor: (String) -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Button { onAuthor(comment.user.id) } label: {
                UserAvatar(name: comment.user.name, avatarPath: comment.user.avatarUrl, size: 42)
            }
            .buttonStyle(.plain)
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: comment.user.name)
                        .font(KondisFont.titleSmall)
                        .foregroundStyle(Palette.text)
                    Text(verbatim: Self.age(comment.createdAt))
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(Palette.textMuted)
                }
                Text(verbatim: comment.body)
                    .font(KondisFont.bodyLarge)
                    .foregroundStyle(Palette.text)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }

    /// "Just now", then minutes, hours and days ago in the app's language, then the date.
    static func age(_ instant: String) -> String {
        switch CommentAge(instant) {
        case .justNow: return tr("just_now")
        case let .minutes(count): return relative(DateComponents(minute: -count))
        case let .hours(count): return relative(DateComponents(hour: -count))
        case let .days(count): return relative(DateComponents(day: -count))
        case .date: return formatDateTime(instant)
        case let .unparsed(text): return text
        }
    }

    private static func relative(_ components: DateComponents) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = Locale(identifier: AppTranslations.shared.locale)
        formatter.unitsStyle = .full
        return formatter.localizedString(from: components)
    }
}
