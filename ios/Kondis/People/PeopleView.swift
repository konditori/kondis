import KondisCore
import Observation
import SwiftUI

/// Finding people: search by name, follow (which sends a request), cancel a request, unfollow, block and
/// unblock. The server leaves blocked people out of the search, so one blocked here drops off the list once
/// the search reloads; their profile offers the unblock.
@Observable
final class PeopleModel {
    var query = ""
    private(set) var people: [PersonSearchResult] = []
    /// The query that [people] answers.
    private(set) var searchedQuery = ""
    private(set) var loading = false
    private(set) var error: ActionError?
    /// People whose follow or block is being sent, so their buttons wait.
    private(set) var busy: Set<String> = []

    private let repository: SocialRepository
    @ObservationIgnored private var generation = 0

    init(repository: SocialRepository = SocialRepository()) {
        self.repository = repository
    }

    var trimmedQuery: String { peopleQuery(query) }

    /// Searches for the current query; a newer search supersedes an older one still running.
    func search() async {
        generation += 1
        let current = generation
        let text = trimmedQuery
        guard !text.isEmpty else {
            people = []
            searchedQuery = text
            loading = false
            error = nil
            return
        }
        loading = true
        error = nil
        defer { if current == generation { loading = false } }
        do {
            let found = try await repository.searchPeople(text)
            guard current == generation else { return }
            people = found
            searchedQuery = text
        } catch {
            guard !isCancellation(error), current == generation else { return }
            logFailure("Could not search people", error)
            self.error = error.toActionError("could_not_load_people")
        }
    }

    func toggleFollow(_ person: PersonSearchResult) async {
        let action = FollowAction(person.relation)
        await change(person, errorKey: "could_not_update_follow_request", logMessage: "Could not change the follow") {
            try await self.repository.perform(action, on: person.id)
            return action.applied(to: person.relation)
        }
    }

    func setBlocked(_ person: PersonSearchResult, _ blocked: Bool) async {
        await change(person, errorKey: "could_not_update_block", logMessage: "Could not change the block") {
            if blocked {
                try await self.repository.block(person.id)
            } else {
                try await self.repository.unblock(person.id)
            }
            var relation = person.relation
            relation.blockedByViewer = blocked
            return relation
        }
    }

    /// Runs [request], shows the relation it returns at once, then searches again for the server's view, as
    /// the Android client does.
    private func change(
        _ person: PersonSearchResult,
        errorKey: String,
        logMessage: String,
        _ request: () async throws -> SocialRelation
    ) async {
        guard !busy.contains(person.id) else { return }
        busy.insert(person.id)
        defer { busy.remove(person.id) }
        error = nil
        do {
            let relation = try await request()
            if let index = people.firstIndex(where: { $0.id == person.id }) { people[index].relation = relation }
        } catch {
            guard !isCancellation(error) else { return }
            logFailure(logMessage, error)
            self.error = error.toActionError(errorKey)
            return
        }
        await search()
    }
}

struct PeopleView: View {
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator
    @State private var model = PeopleModel()
    @State private var confirmBlock: PersonSearchResult?

    var body: some View {
        List {
            if let error = model.error {
                Section {
                    ActionErrorText(error: error)
                }
                .listRowBackground(Palette.surface)
            }
            if !model.people.isEmpty {
                Section {
                    ForEach(model.people) { person in
                        row(person)
                    }
                }
                .listRowBackground(Palette.surface)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Palette.page.ignoresSafeArea())
        .overlay { emptyState }
        .searchable(
            text: $model.query,
            placement: .navigationBarDrawer(displayMode: .always),
            prompt: tr("search_by_name")
        )
        .autocorrectionDisabled()
        .textInputAutocapitalization(.words)
        .navigationTitle(tr("find_people"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Palette.page, for: .navigationBar)
        .task(id: model.query) {
            // A short pause, so a search is not sent for every letter typed.
            if !model.trimmedQuery.isEmpty {
                do {
                    try await Task.sleep(for: .milliseconds(250))
                } catch {
                    return
                }
            }
            await model.search()
        }
        .confirmationDialog(
            tr("block_person_title", confirmBlock?.user.name ?? ""),
            isPresented: Binding(get: { confirmBlock != nil }, set: { if !$0 { confirmBlock = nil } }),
            titleVisibility: .visible,
            presenting: confirmBlock
        ) { person in
            Button(tr("block"), role: .destructive) {
                Task { await model.setBlocked(person, true) }
            }
            .accessibilityIdentifier("confirm-block")
        } message: { _ in
            Text(tr("block_person_message"))
        }
        .accessibilityIdentifier("people-screen")
    }

    @ViewBuilder
    private var emptyState: some View {
        if model.trimmedQuery.isEmpty {
            ContentUnavailableView(
                tr("find_people"),
                systemImage: "person.2",
                description: Text(tr("follow_athletes_description"))
            )
        } else if model.people.isEmpty, model.error == nil {
            if model.loading || model.searchedQuery != model.trimmedQuery {
                ProgressView()
            } else {
                ContentUnavailableView(tr("no_people_found"), systemImage: "magnifyingglass")
            }
        }
    }

    private func row(_ person: PersonSearchResult) -> some View {
        let action = FollowAction(person.relation)
        let busy = model.busy.contains(person.id)
        return HStack(spacing: 12) {
            Button {
                navigator.openProfile(person.id, accountId: app.accountId)
            } label: {
                HStack(spacing: 12) {
                    Avatar(user: person.user, size: 40)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(person.user.name)
                            .font(KondisFont.titleMedium)
                            .foregroundStyle(Palette.text)
                        if let status = person.relation.statusKey {
                            Text(tr(status))
                                .font(KondisFont.bodySmall)
                                .foregroundStyle(Palette.textMuted)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("person-\(person.id)")

            if person.relation.blockedByViewer {
                Button(tr("unblock")) { Task { await model.setBlocked(person, false) } }
                    .buttonStyle(.bordered)
                    .disabled(busy)
                    .accessibilityIdentifier("unblock-\(person.id)")
            } else if !person.relation.blockedViewer {
                Button {
                    Task { await model.toggleFollow(person) }
                } label: {
                    if busy {
                        ProgressView()
                    } else {
                        Label(tr(action.labelKey), systemImage: followSymbol(action))
                            .labelStyle(.titleAndIcon)
                    }
                }
                .buttonStyle(.bordered)
                .tint(action == .follow ? Palette.accentText : Palette.text)
                .font(KondisFont.labelLarge)
                .disabled(busy)
                .accessibilityIdentifier("follow-\(person.id)")
            }
        }
        .padding(.vertical, 2)
        .swipeActions(edge: .trailing) { blockButton(person) }
        .contextMenu { blockButton(person) }
    }

    @ViewBuilder
    private func blockButton(_ person: PersonSearchResult) -> some View {
        if person.relation.blockedByViewer {
            Button {
                Task { await model.setBlocked(person, false) }
            } label: {
                Label(tr("unblock"), systemImage: "hand.raised.slash")
            }
        } else {
            Button(role: .destructive) {
                confirmBlock = person
            } label: {
                Label(tr("block"), systemImage: "hand.raised")
            }
        }
    }

    private func followSymbol(_ action: FollowAction) -> String {
        switch action {
        case .follow: "person.badge.plus"
        case .cancelRequest: "person.badge.clock"
        case .unfollow: "person.badge.minus"
        }
    }
}
