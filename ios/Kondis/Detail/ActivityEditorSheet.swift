import KondisCore
import SwiftUI

/// The athlete's changes to an activity: name, sport, description, photos, tags and whether it counts in the
/// rankings, as the Android client's ActivityEditor. Deleting is here too, behind a confirmation.
struct ActivityEditorSheet: View {
    let model: ActivityDetailModel
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var description: String
    @State private var sport: String
    @State private var excludeFromRankings: Bool
    @State private var tags: [String]
    @State private var confirmingDelete = false
    /// The photos as the editor opened on them, and as the athlete has removed and reordered them since. Both are
    /// state: the activity can get new photos while the editor is open, and those must not count as removed.
    @State private var photosAtEdit: [ActivityImage]
    @State private var photos: [ActivityImage]

    init(activity: ActivityDetail, model: ActivityDetailModel) {
        self.model = model
        _name = State(initialValue: activity.name ?? "")
        _description = State(initialValue: activity.description ?? "")
        _sport = State(initialValue: activity.sport)
        _excludeFromRankings = State(initialValue: activity.excludeFromRankings)
        _tags = State(initialValue: activity.tags)
        _photosAtEdit = State(initialValue: activity.images)
        _photos = State(initialValue: activity.images)
    }

    private var busy: Bool { model.saving || model.deleting }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(tr("activity_name"), text: $name)
                        .textInputAutocapitalization(.sentences)
                        .submitLabel(.done)
                        .accessibilityIdentifier("activity-edit-name")
                } header: {
                    Text(tr("name"))
                }
                Section {
                    NavigationLink {
                        ActivitySportPicker(selection: $sport)
                    } label: {
                        LabeledContent {
                            HStack(spacing: 8) {
                                SportIcon(sport: sport)
                                    .frame(width: 18, height: 18)
                                Text(verbatim: sportLabel(sport))
                            }
                        } label: {
                            Text(tr("activity_type"))
                        }
                    }
                    .accessibilityIdentifier("activity-edit-sport")
                }
                Section {
                    TextField(tr("add_description"), text: $description, axis: .vertical)
                        .lineLimit(3 ... 12)
                        .accessibilityIdentifier("activity-edit-description")
                } header: {
                    Text(tr("description"))
                }
                if !photosAtEdit.isEmpty {
                    EditorPhotosSection(photos: $photos)
                }
                Section {
                    Toggle(tr("exclude_from_rankings"), isOn: $excludeFromRankings)
                        .tint(Palette.accent)
                        .accessibilityIdentifier("activity-edit-exclude")
                }
                Section {
                    ForEach(ActivityDetailRules.editableTags) { entry in
                        Button {
                            tags = ActivityDetailRules.toggled(tags, entry.tag)
                        } label: {
                            HStack {
                                Text(tr(entry.key)).foregroundStyle(Palette.text)
                                Spacer()
                                if tags.contains(entry.tag) {
                                    Image(systemName: "checkmark").foregroundStyle(Palette.accentText)
                                }
                            }
                        }
                        .accessibilityAddTraits(tags.contains(entry.tag) ? .isSelected : [])
                        .accessibilityIdentifier("activity-edit-tag-\(entry.tag)")
                    }
                } header: {
                    Text(tr("tags"))
                }
                if let error = model.mutationError {
                    Section {
                        ActionErrorText(error: error)
                    }
                }
                Section {
                    Button(role: .destructive) {
                        confirmingDelete = true
                    } label: {
                        if model.deleting { Text(tr("deleting")) } else { Text(tr("delete_activity")) }
                    }
                    .accessibilityIdentifier("activity-delete")
                }
            }
            .scrollContentBackground(.hidden)
            .background(Palette.page)
            .disabled(busy)
            .navigationTitle(tr("edit_activity"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("common_cancel")) { dismiss() }
                        .disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if model.saving {
                        ProgressView()
                    } else {
                        Button(tr("common_save"), action: save)
                            .disabled(busy)
                            .accessibilityIdentifier("activity-edit-save")
                    }
                }
            }
            .confirmationDialog(tr("delete_activity"), isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button(tr("common_delete"), role: .destructive) { Task { await model.delete() } }
                    .accessibilityIdentifier("delete-activity-confirm")
                Button(tr("common_cancel"), role: .cancel) {}
            } message: {
                Text(tr("delete_activity_confirmation"))
            }
        }
        .interactiveDismissDisabled(busy)
        .accessibilityIdentifier("activity-editor")
    }

    private func save() {
        let update = ActivityDetailRules.update(
            name: name,
            description: description,
            sport: sport,
            excludeFromRankings: excludeFromRankings,
            tags: tags
        )
        let photoChanges = PhotoChanges.between(original: photosAtEdit, kept: photos.map(\.id))
        Task {
            if await model.update(update, photos: photoChanges) { dismiss() }
        }
    }
}

/// Every sport, the popular ones first, with a search, as the record screen's sport sheet lists them.
struct ActivitySportPicker: View {
    @Binding var selection: String
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        let choices = ActivityDetailRules.sportChoices(query: query, current: selection)
        List {
            if !choices.popular.isEmpty {
                Section {
                    ForEach(choices.popular, id: \.self) { row($0) }
                } header: {
                    Text(tr("popular"))
                }
            }
            if !choices.more.isEmpty {
                Section {
                    ForEach(choices.more, id: \.self) { row($0) }
                } header: {
                    Text(tr("more_activities"))
                }
            }
            if choices.popular.isEmpty, choices.more.isEmpty {
                Text(tr("no_sports_found")).foregroundStyle(Palette.textMuted)
            }
        }
        .searchable(text: $query, prompt: Text(tr("search_sports")))
        .navigationTitle(tr("choose_sport"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ sport: String) -> some View {
        Button {
            selection = sport
            dismiss()
        } label: {
            HStack(spacing: 12) {
                SportIcon(sport: sport)
                    .frame(width: 22, height: 22)
                    .foregroundStyle(Palette.accentText)
                Text(verbatim: sportLabel(sport)).foregroundStyle(Palette.text)
                Spacer()
                if sport == selection {
                    Image(systemName: "checkmark").foregroundStyle(Palette.accentText)
                }
            }
        }
        .accessibilityAddTraits(sport == selection ? .isSelected : [])
        .accessibilityIdentifier("sport-\(sport)")
    }
}
