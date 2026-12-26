import KondisCore
import PhotosUI
import SwiftUI

/// One activity: its route, figures, photos and videos, likes, lifts, best efforts and splits, as the Android
/// client's ActivityDetailScreen. The athlete edits, adds photos and videos to or deletes it from the toolbar menu.
struct ActivityDetailView: View {
    let id: String
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator
    @State private var model: ActivityDetailModel
    @State private var editing = false
    @State private var confirmingDelete = false
    @State private var showingMap = false
    @State private var photoViewer: PhotoViewerRequest?
    @State private var choosingPhotos = false
    @State private var pickedPhotos: [PhotosPickerItem] = []
    @State private var descriptionExpanded = false

    init(id: String) {
        self.id = id
        _model = State(initialValue: ActivityDetailModel(id: id))
    }

    var body: some View {
        content
            .background(Palette.surface.ignoresSafeArea())
            .navigationTitle(model.activity?.summary().displayName ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if model.canChange {
                    ToolbarItem(placement: .topBarTrailing) { actionsMenu }
                }
            }
            .task { await model.load() }
            .task { await model.observeEvents(comments: false) }
            .task { await VideoUploadCenter.shared.loadCapabilities() }
            .sheet(isPresented: $editing) {
                if let activity = model.activity {
                    ActivityEditorSheet(activity: activity, model: model)
                        .environment(app)
                        .environment(navigator)
                }
            }
            .confirmationDialog(tr("delete_activity"), isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button(tr("common_delete"), role: .destructive) { Task { await model.delete() } }
                    .accessibilityIdentifier("delete-activity-confirm")
                Button(tr("common_cancel"), role: .cancel) {}
            } message: {
                Text(tr("delete_activity_confirmation"))
            }
            .fullScreenCover(isPresented: $showingMap) {
                if let activity = model.activity {
                    if let place = ActivityDetailRules.place(track: activity.track, location: activity.location) {
                        ActivityMapViewer(place: place)
                    } else if let track = activity.track {
                        ActivityMapViewer(track: track) { await model.recordedTrack(for: track) }
                    }
                }
            }
            .fullScreenCover(item: $photoViewer) { request in
                ActivityPhotoViewer(model: model, initialIndex: request.index)
                    .environment(app)
                    .environment(navigator)
            }
            .photosPicker(
                isPresented: $choosingPhotos,
                selection: $pickedPhotos,
                maxSelectionCount: 20,
                matching: model.acceptsVideos ? PHPickerFilter.any(of: [.images, .videos]) : PHPickerFilter.images
            )
            .onChange(of: pickedPhotos) { _, items in
                guard !items.isEmpty else { return }
                Task {
                    await model.uploadMedia(items)
                    pickedPhotos = []
                }
            }
            // The server refused the activity, so the feed's copy went: an empty map would have no way back.
            .onChange(of: model.activity == nil) { _, gone in
                if gone { showingMap = false }
            }
            .onChange(of: model.deleted) { _, deleted in
                guard deleted else { return }
                editing = false
                navigator.pop()
            }
    }

    @ViewBuilder
    private var content: some View {
        if let activity = model.activity {
            ScrollView {
                detail(activity)
            }
            .refreshable { await model.load() }
            .accessibilityIdentifier("activity-detail-list")
        } else {
            placeholder
        }
    }

    private var placeholder: some View {
        VStack(spacing: 12) {
            if model.queuedForSync {
                Image(systemName: "icloud.slash").font(.largeTitle).foregroundStyle(Palette.accentText)
                Text(tr("saved_waiting_to_sync"))
                    .multilineTextAlignment(.center)
                    .foregroundStyle(Palette.textMuted)
            } else {
                loadProgress
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// The activity is on its way, or why it is not.
    @ViewBuilder
    private var loadProgress: some View {
        if let error = model.loadError {
            Image(systemName: "icloud.slash").font(.largeTitle).foregroundStyle(Palette.danger)
            ActionErrorText(error: error)
            Button(tr("try_again")) { Task { await model.load() } }
                .accessibilityIdentifier("activity-retry")
        } else {
            ProgressView()
        }
    }

    private var actionsMenu: some View {
        Menu {
            Button(
                model.acceptsVideos ? tr("add_photos_and_videos") : tr("add_photos"),
                systemImage: "photo.badge.plus"
            ) { choosingPhotos = true }
                .accessibilityIdentifier("activity-add-photos")
            Button(tr("edit"), systemImage: "pencil") {
                model.mutationError = nil
                editing = true
            }
            .accessibilityIdentifier("activity-edit")
            Button(tr("common_delete"), systemImage: "trash", role: .destructive) { confirmingDelete = true }
                .accessibilityIdentifier("activity-delete")
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel(tr("more_options"))
        .accessibilityIdentifier("activity-more-options")
        .disabled(model.deleting)
    }

    private func detail(_ activity: ActivityDetail) -> some View {
        let units = app.units
        let hasRoute = ActivityDetailRules.hasRoute(activity.track)
        let place = ActivityDetailRules.place(track: activity.track, location: activity.location)
        return LazyVStack(alignment: .leading, spacing: 0) {
            if hasRoute, let track = activity.track {
                routeHeader(track: track, images: activity.images)
            } else if let place {
                placeHeader(place)
            }
            DetailTitleBlock(activity: activity) { userId in
                navigator.openProfile(userId, accountId: app.accountId)
            }
            if !hasRoute, !activity.images.isEmpty {
                ActivityPhotoStrip(images: activity.images) { photoViewer = PhotoViewerRequest(index: $0) }
                    .padding(.bottom, 20)
            }
            if model.isOwner {
                PendingVideoTiles(activityId: activity.id, shownIds: Set(activity.images.map(\.id)))
            }
            DetailStats(activity: activity, units: units)
            if model.queuedForSync {
                HStack(spacing: 10) {
                    Image(systemName: "icloud.slash").foregroundStyle(Palette.accentText)
                    Text(tr("saved_waiting_to_sync")).foregroundStyle(Palette.textMuted)
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("activity-waiting-to-sync")
            } else {
                DetailSocialSection(activity: activity, liking: model.liking) {
                    Task { await model.toggleLike() }
                }
            }
            status
            if let description = activity.description, !description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text(verbatim: description)
                    .font(KondisFont.bodyLarge)
                    .foregroundStyle(Palette.text)
                    .lineLimit(descriptionExpanded ? nil : 10)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(20)
                    .contentShape(Rectangle())
                    .onTapGesture { descriptionExpanded = true }
                    .accessibilityIdentifier("activity-description")
            }
            if let strength = activity.strength {
                DetailStrengthSection(
                    strength: strength,
                    blocks: model.strengthBlocks,
                    blocksFailed: model.strengthBlocksFailed,
                    units: units
                )
            }
            if ActivityDetailRules.showsMatchedRoutes(activity.matchedRouteCount), let count = activity.matchedRouteCount {
                RepeatedRouteCard(activityId: activity.id, count: count)
            }
            bestEfforts(activity, units: units)
            if !ActivityDetailRules.isCycling(activity.sport), SplitsTable.hasSplits(activity.analysis, units: units) {
                DetailSectionTitle(eyebrow: nil, title: tr("splits"))
                SplitsTable(analysis: activity.analysis, units: units)
            }
            if let profile = activity.analysis?.profile, let data = ElevationChartData(profile: profile, units: units) {
                DetailSectionTitle(eyebrow: nil, title: tr("elevation_profile"))
                ElevationProfileChart(data: data)
            }
            // Below what the feed's copy shows, so nothing above moves when the rest takes its place.
            if !model.isComplete {
                VStack(spacing: 12) { loadProgress }
                    .padding(24)
                    .frame(maxWidth: .infinity)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("activity-detail-pending")
            }
        }
        .padding(.bottom, 32)
    }

    /// Photo uploads in progress and failed changes, under the like button.
    @ViewBuilder
    private var status: some View {
        if model.uploadingPhotos {
            HStack(spacing: 10) {
                ProgressView()
                Text(tr("uploading_photos")).foregroundStyle(Palette.textMuted)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
        }
        if let error = model.mutationError, !editing {
            ActionErrorText(error: error)
                .padding(.horizontal, 20)
                .padding(.vertical, 8)
                .accessibilityIdentifier("activity-mutation-error")
        }
    }

    /// Where an activity without a route was done, such as a strength workout: a pin, smaller than a route's
    /// map. Its photos stay in the strip under the title.
    private func placeHeader(_ place: GeoPoint) -> some View {
        ActivityPlaceMap(place: place)
            .frame(height: 200)
            .frame(maxWidth: .infinity)
            .overlay {
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture { showingMap = true }
                    .accessibilityElement()
                    .accessibilityLabel(tr("activity_location_map"))
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { showingMap = true }
                    .accessibilityIdentifier("activity-location-map")
            }
    }

    /// The route, with the first photo in its corner when there are photos.
    private func routeHeader(track: Track, images: [ActivityImage]) -> some View {
        ActivityRouteMap(track: track)
            .frame(height: 320)
            .frame(maxWidth: .infinity)
            .overlay {
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture { showingMap = true }
                    .accessibilityElement()
                    .accessibilityLabel(tr("activity_route_map"))
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { showingMap = true }
                    .accessibilityIdentifier("activity-route-map")
            }
            .overlay(alignment: .bottomLeading) {
                if let first = images.first {
                    Button { photoViewer = PhotoViewerRequest(index: 0) } label: {
                        DetailPhotoThumbnail(image: first)
                            .frame(width: 76, height: 76)
                            .overlay(alignment: .bottomTrailing) {
                                if images.count > 1 {
                                    Text(verbatim: "+\(images.count - 1)")
                                        .font(KondisFont.labelSmall)
                                        .foregroundStyle(.white)
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 2)
                                        .background(Color.black.opacity(0.75))
                                }
                            }
                            .clipShape(RoundedRectangle(cornerRadius: Radius.panel))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(tr("open_activity_photos"))
                    .accessibilityIdentifier("open-activity-photos")
                    .padding(14)
                }
            }
    }

    @ViewBuilder
    private func bestEfforts(_ activity: ActivityDetail, units: UnitSystem) -> some View {
        if let efforts = activity.bestEfforts, !efforts.isEmpty {
            let distance = efforts.filter { !BestEffortText.isPower($0.type) }
            let power = efforts.filter { BestEffortText.isPower($0.type) }
            DetailSectionTitle(eyebrow: nil, title: tr("best_efforts"))
            if activity.excludeFromRankings {
                Text(tr("excluded_from_rankings_note"))
                    .font(KondisFont.bodySmall)
                    .foregroundStyle(Palette.textMuted)
                    .padding(.horizontal, 20)
                    .padding(.bottom, 10)
            }
            if !distance.isEmpty {
                BestEffortsTable(
                    efforts: distance,
                    sport: activity.sport,
                    units: units,
                    excludedFromRankings: activity.excludeFromRankings
                )
            }
            if !power.isEmpty {
                PowerBestEffortsTable(efforts: power, units: units, excludedFromRankings: activity.excludeFromRankings)
            }
        }
    }
}
