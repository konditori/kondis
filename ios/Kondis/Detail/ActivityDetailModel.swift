import Foundation
import KondisCore
import Observation
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// One activity with its discussion, as the Android client's ActivityDetailViewModel holds them. The detail
/// and the discussion screens each keep their own, like Android's per-screen view models.
///
/// The activity comes from [ActivityRepository]'s cache, so it shows at once (and offline) when it was opened
/// before, and every change also reaches the feed's card. One that was not opened before shows as the feed has it
/// until its detail is there.
@Observable
final class ActivityDetailModel {
    let id: String
    private(set) var loading = false
    private(set) var loadError: ActionError?

    private(set) var saving = false
    private(set) var deleting = false
    private(set) var liking = false
    private(set) var uploadingPhotos = false
    /// The photos of the last upload that are not on the activity, and the picked ones their numbers count.
    private(set) var failedPhotos: FailedPhotos?
    @ObservationIgnored private var failedFrom: [PhotosPickerItem] = []
    /// A failed edit, like or delete, shown until the next attempt.
    var mutationError: ActionError?
    /// Set once the activity is gone; the screen then leaves.
    private(set) var deleted = false

    private(set) var thread = CommentThread()
    private(set) var commentsLoading = false
    private(set) var loadingMoreComments = false
    private(set) var commenting = false
    var commentError: ActionError?

    /// The finished workout's logged sets, nil until they load.
    private(set) var strengthBlocks: [StrengthViewBlock]?
    private(set) var strengthBlocksFailed = false
    @ObservationIgnored private var strengthWorkoutId: String?

    /// The last detail fetched, for when the cache cannot hold it (another account signed in meanwhile).
    private var fetched: ActivityDetail?
    /// The feed's copy, to show while there is no detail.
    private var feedCopy = ActivityFeedCopy()
    /// The track with every point that the full-screen map loaded, and the simplified one it was loaded for.
    @ObservationIgnored private var recorded: (simplified: Track, track: Track)?
    /// The heart as tapped, until the server answers.
    private var likeOverride: (liked: Bool, count: Int)?

    @ObservationIgnored private let repository: ActivityRepository
    @ObservationIgnored private let events: ActivityEventClient
    /// The discussion needs the activity but not the lifts behind it.
    @ObservationIgnored private let loadsStrengthSets: Bool

    init(
        id: String,
        loadsStrengthSets: Bool = true,
        repository: ActivityRepository = .shared,
        events: ActivityEventClient = .shared
    ) {
        self.id = id
        self.loadsStrengthSets = loadsStrengthSets
        self.repository = repository
        self.events = events
    }

    private var shown: ShownActivity? {
        feedCopy.shown(
            detail: repository.detail(id: id) ?? fetched,
            card: repository.activity(id: id),
            accountKey: repository.accountKey
        )
    }

    /// Whether the detail is there. Until then [activity] is the feed's copy, which is not to be changed.
    var isComplete: Bool { shown?.isComplete == true }

    var activity: ActivityDetail? {
        guard var detail = shown?.activity else { return nil }
        if let likeOverride {
            detail.viewerLiked = likeOverride.liked
            detail.likeCount = likeOverride.count
        }
        return detail
    }

    /// Only the athlete edits, deletes or adds photos to an activity.
    var isOwner: Bool {
        guard let activity else { return false }
        guard let owner = activity.userId ?? activity.athlete?.id else { return true }
        return owner == AppModel.shared.accountId
    }

    /// Whether the viewer may edit the activity, delete it and add or delete photos now.
    var canChange: Bool { isComplete && isOwner }

    // MARK: Loading

    /// Shows the cached detail, or without one the feed's copy, then fetches a fresh one.
    func load() async {
        // The cache may drop the detail again as other activities open, so keep it here too.
        fetched = await repository.loadDetail(id: id) ?? fetched
        feedCopy.hold(repository.activity(id: id), accountKey: repository.accountKey)
        loading = true
        loadError = nil
        defer { loading = false }
        // What shows already names the workout, so its sets need not wait for the activity.
        let workoutId = activity?.strength?.workoutId
        async let sets: Void = loadStrengthBlocks(workoutId)
        do {
            let detail = try await repository.refreshDetail(id: id)
            fetched = detail
            await sets
            await loadStrengthBlocks(detail.strength?.workoutId)
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not refresh the activity", error)
            feedCopy.detailFailed(error)
            loadError = error.toActionError("could_not_load_activity")
            await sets
        }
    }

    /// The track with every recorded point behind [simplified], or nil when there is no getting it now.
    func recordedTrack(for simplified: Track) async -> Track? {
        if let recorded, recorded.simplified == simplified { return recorded.track }
        do {
            guard let track = try await repository.recordedTrack(id: id) else { return nil }
            recorded = (simplified, track)
            return track
        } catch {
            if !isCancellation(error) { logFailure("Could not load the recorded track", error) }
            return nil
        }
    }

    /// Every set of the workout behind a strength activity, once per workout.
    private func loadStrengthBlocks(_ workoutId: String?) async {
        guard loadsStrengthSets, let workoutId, workoutId != strengthWorkoutId else { return }
        strengthWorkoutId = workoutId
        do {
            strengthBlocks = try await AppModel.shared.api().liveStrengthWorkout(id: workoutId).blocks
            strengthBlocksFailed = false
        } catch {
            strengthWorkoutId = nil
            guard !isCancellation(error) else { return }
            logFailure("Could not load the workout's sets", error)
            strengthBlocksFailed = true
        }
    }

    /// Loads the discussion from its start, as far as it already shows.
    func loadComments() async {
        commentsLoading = true
        defer { commentsLoading = false }
        do {
            var fresh = CommentThread()
            repeat {
                fresh.append(try await repository.comments(id: id, cursor: fresh.nextCursor))
            } while thread.needsMore(than: fresh)
            thread = fresh
            commentError = nil
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not load comments", error)
            commentError = error.toActionError("could_not_load_comments")
        }
    }

    func loadMoreComments() async {
        guard let cursor = thread.nextCursor, !loadingMoreComments, !commentsLoading else { return }
        loadingMoreComments = true
        commentError = nil
        defer { loadingMoreComments = false }
        do {
            thread.append(try await repository.comments(id: id, cursor: cursor))
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not load more comments", error)
            commentError = error.toActionError("could_not_load_more")
        }
    }

    /// Refreshes the activity and its comments, for pull to refresh on the discussion.
    func refreshDiscussion() async {
        await load()
        await loadComments()
    }

    // MARK: Changes

    func toggleLike() async {
        guard let current = activity, !liking else { return }
        let liked = !current.viewerLiked
        // The heart answers at once; the server's count replaces the guess.
        likeOverride = (liked, max(0, current.likeCount + (liked ? 1 : -1)))
        liking = true
        mutationError = nil
        defer {
            liking = false
            likeOverride = nil
        }
        do {
            let state = try await repository.setLiked(id: id, liked: liked)
            fetched?.viewerLiked = state.liked
            fetched?.likeCount = state.likeCount
            feedCopy.applyLikeCount(state.likeCount, liked: state.liked)
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not change the like", error)
            mutationError = error.toActionError("could_not_like_activity")
        }
    }

    /// Saves the editor's changes; false when they did not save, so the editor stays open.
    /// Saves the editor: the activity's fields, then the photos the athlete removed or moved.
    func update(_ update: ActivityUpdate, photos: PhotoChanges = PhotoChanges()) async -> Bool {
        saving = true
        mutationError = nil
        defer { saving = false }
        do {
            try await repository.updateActivity(id: id, update)
            fetched = repository.detail(id: id) ?? fetched
            if !photos.isEmpty { try await applyPhotoChanges(photos) }
            return true
        } catch {
            guard !isCancellation(error) else { return false }
            logFailure("Could not update the activity", error)
            mutationError = error.toActionError("could_not_save_activity")
            return false
        }
    }

    func delete() async {
        guard !deleting else { return }
        deleting = true
        mutationError = nil
        defer { deleting = false }
        do {
            try await repository.deleteActivity(id: id)
            deleted = true
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not delete the activity", error)
            mutationError = error.toActionError("could_not_delete_activity")
        }
    }

    /// Posts a comment; false when it did not post, so the draft stays.
    func addComment(_ body: String) async -> Bool {
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !commenting else { return false }
        commenting = true
        commentError = nil
        defer { commenting = false }
        do {
            let comment = try await repository.addComment(id: id, body: trimmed)
            thread.add(comment)
            fetched = repository.detail(id: id) ?? fetched
            return true
        } catch {
            guard !isCancellation(error) else { return false }
            logFailure("Could not add the comment", error)
            commentError = error.toActionError("could_not_post_comment")
            return false
        }
    }

    /// Whether the server takes videos, so the picker offers them next to photos.
    var acceptsVideos: Bool { VideoUploadCenter.shared.acceptsVideos }

    /// Sends what the athlete picked: videos go to [VideoUploadCenter], which uploads them in the background and
    /// shows a tile for each until it is ready, and photos upload here, in order.
    func uploadMedia(_ items: [PhotosPickerItem]) async {
        guard !items.isEmpty else { return }
        let isVideo: (PhotosPickerItem) -> Bool = { VideoUploadFiles.isVideo($0.supportedContentTypes) }
        for (index, video) in items.filter(isVideo).enumerated() {
            VideoUploadCenter.shared.add(video, activityId: id, index: index)
        }
        await uploadPhotos(items.filter { !isVideo($0) })
    }

    /// Uploads the picked photos in order, as the Android client does, then shows them.
    func uploadPhotos(_ items: [PhotosPickerItem]) async {
        await send(items.indices.map { $0 + 1 }, of: items, after: FailedPhotos())
    }

    /// Sends the photos again that did not arrive.
    func retryPhotos() async {
        guard let failed = failedPhotos, failed.canRetry else { return }
        await send(failed.unsent, of: failedFrom, after: failed)
    }

    /// Sends the [items] with these numbers. [before] holds the ones an earlier try failed on for good, which the
    /// message keeps naming.
    private func send(_ numbers: [Int], of items: [PhotosPickerItem], after before: FailedPhotos) async {
        guard !numbers.isEmpty else { return }
        uploadingPhotos = true
        failedPhotos = nil
        mutationError = nil
        defer { uploadingPhotos = false }
        let account = repository.accountKey
        // Cancelled: the screen went away, and nobody waits for a message.
        guard let failed = try? await sendPhotos(numbers, send: { @MainActor number in
            try await self.sendPhoto(items[number - 1], number: number, account: account)
        }) else { return }
        let missing = failed.after(before)
        if !missing.isEmpty {
            failedPhotos = missing
            failedFrom = items
        }
        guard failed.tooLarge.count + failed.refused.count + failed.unsent.count < numbers.count else { return }
        do {
            fetched = try await repository.refreshDetail(id: id)
        } catch {
            // The photos are there all the same.
            logFailure("Could not refresh the activity after uploading images", error)
        }
    }

    /// Sends one photo. It is read only now, and again for another try, so one original is in memory at a time.
    private func sendPhoto(_ item: PhotosPickerItem, number: Int, account: String?) async throws {
        do {
            let data: Data?
            do {
                data = try await item.loadTransferable(type: Data.self)
            } catch {
                throw isCancellation(error) ? error : UnreadablePhotoError(error)
            }
            guard let data else { throw UnreadablePhotoError() }
            guard let file = Self.uploadFile(data: data, type: item.supportedContentTypes.first, index: number - 1)
            else { throw KondisError("Unknown image format") }
            guard repository.accountKey == account else { throw SignedOutError() }
            try await repository.uploadImage(activityId: id, file: file)
        } catch {
            if !isCancellation(error) { logFailure("Could not upload photo \(number)", error) }
            throw error
        }
    }

    /// Deletes the removed photos, then gives the moved ones their new places, and shows the photos the server
    /// has afterwards, whether or not every request went through.
    private func applyPhotoChanges(_ changes: PhotoChanges) async throws {
        let api = try await AppModel.shared.api()
        let activityId = id
        do {
            try await changes.send(
                remove: { try await api.deleteActivityImage(activityId: activityId, imageId: $0) },
                reorder: {
                    try await api.updateActivityImageOrder(
                        activityId: activityId, imageId: $0.id, sortOrder: $0.sortOrder
                    )
                }
            )
        } catch {
            fetched = (try? await repository.refreshDetail(id: id)) ?? fetched
            throw error
        }
        fetched = try await repository.refreshDetail(id: id)
    }

    func deletePhoto(_ imageId: String) async {
        mutationError = nil
        do {
            try await repository.deleteImage(activityId: id, imageId: imageId)
            fetched?.images.removeAll { $0.id == imageId }
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not delete the image", error)
            mutationError = error.toActionError("could_not_delete_photo")
            return
        }
        do {
            fetched = try await repository.refreshDetail(id: id)
        } catch {
            // The photo is gone all the same.
            logFailure("Could not refresh the activity after deleting an image", error)
        }
    }

    /// The photo as the server takes it: as picked (a HEIC keeps its place and time) when the server reads the
    /// format, else re-encoded as JPEG.
    private static func uploadFile(data: Data, type: UTType?, index: Int) -> MultipartFile? {
        let stamp = Int(Date().timeIntervalSince1970)
        if let type, let fileExtension = type.preferredFilenameExtension?.lowercased(),
           ActivityDetailRules.isUploadableImageExtension(fileExtension) {
            return MultipartFile(
                fileName: "photo-\(stamp)-\(index + 1).\(fileExtension)",
                mimeType: type.preferredMIMEType ?? "application/octet-stream",
                data: data
            )
        }
        guard let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.9) else { return nil }
        return MultipartFile(fileName: "photo-\(stamp)-\(index + 1).jpg", mimeType: "image/jpeg", data: jpeg)
    }

    // MARK: Live updates

    /// Follows the server's events for this activity while the screen is open: a like brings the new count, every
    /// comment or edit refreshes the activity, and with [comments] a comment event reloads the discussion. A
    /// reconnection reloads too, for what happened while the connection was down.
    func observeEvents(comments: Bool) async {
        var connections = 0
        for await event in events.observe(activityId: id) {
            if event.isConnected {
                connections += 1
                // The screen loaded itself as it opened; only a reconnection has anything to catch up on.
                guard connections > 1 else { continue }
            }
            if let likeCount = event.likeCount {
                fetched?.likeCount = likeCount
                feedCopy.applyLikeCount(likeCount)
                await repository.applyLikeCount(id: id, likeCount)
                continue
            }
            await load()
            if comments, event.isConnected || event.type.hasPrefix("activity.comment.") { await loadComments() }
        }
    }
}
