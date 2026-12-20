import Foundation
import KondisCore
import Observation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A video picked from the photo library, copied to a file of the app's own: the picker's file is gone once the
/// import ends, and the upload reads the file piece by piece for as long as it takes.
nonisolated struct PickedVideo: Transferable, Sendable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { video in
            SentTransferredFile(video.url)
        } importing: { received in
            PickedVideo(url: try VideoUploadFiles.copy(received.file))
        }
    }
}

/// The copies of picked videos, in a folder of the app's temporary directory.
nonisolated enum VideoUploadFiles {
    static var directory: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("video-uploads", isDirectory: true)
    }

    static func copy(_ file: URL) throws -> URL {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let fileExtension = file.pathExtension.isEmpty ? "mov" : file.pathExtension.lowercased()
        let copy = directory.appendingPathComponent("\(UUID().uuidString).\(fileExtension)")
        try FileManager.default.copyItem(at: file, to: copy)
        return copy
    }

    static func remove(_ url: URL?) {
        guard let url else { return }
        try? FileManager.default.removeItem(at: url)
    }

    /// Whether a picked item is a video rather than a photo. A Live Photo carries a movie too, but is a photo.
    static func isVideo(_ types: [UTType]) -> Bool {
        types.contains { $0.conforms(to: .movie) } && !types.contains { $0.conforms(to: .image) }
    }
}

/// The videos the athlete is adding to activities, from the copy out of the photo library to the end of the
/// server's conversion. It outlives the activity screen, so an upload goes on while the athlete looks elsewhere
/// in the app, and the screen shows where each one stands when it opens again.
@Observable
final class VideoUploadCenter {
    static let shared = VideoUploadCenter()

    /// One video on its way.
    struct Upload: Identifiable, Hashable {
        /// This device's id for the upload; the server's id comes once the upload has started.
        let id: String
        let activityId: String
        var videoId: String?
        var phase: VideoUploadPhase = .preparing
        /// Why the picked file cannot go at all, found before anything was sent.
        var problem: VideoPickProblem?

        var isFailed: Bool { problem != nil || phase.isFailed }
    }

    private(set) var uploads: [Upload] = []
    /// What the signed-in server says about videos; nil until it has been asked.
    private(set) var capabilities: VideoUploadCapabilities?

    @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var capabilitiesChecked: (server: String, at: Date)?

    /// A chunk may take up to 15 minutes over a slow connection.
    private static let transport = URLSessionTransport(resourceTimeout: 900)

    init() {
        // Copies left by an earlier run of the app belong to uploads that ended with it.
        VideoUploadFiles.remove(VideoUploadFiles.directory)
    }

    /// Whether the server takes videos, so the picker offers them.
    var acceptsVideos: Bool { capabilities?.enabled == true }

    func uploads(for activityId: String) -> [Upload] {
        uploads.filter { $0.activityId == activityId }
    }

    /// Asks the server whether it takes videos, at most every five minutes, and again after a change of server.
    func loadCapabilities() async {
        let server = AppModel.shared.settings.serverUrl
        if let checked = capabilitiesChecked, checked.server == server, Date().timeIntervalSince(checked.at) < 300 { return }
        if capabilitiesChecked?.server != server { capabilities = nil }
        do {
            let response = try await AppModel.shared.api().uploadCapabilities()
            capabilities = response.video ?? VideoUploadCapabilities(enabled: false)
            capabilitiesChecked = (server, Date())
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not read the server's upload capabilities", error)
        }
    }

    /// Starts uploading the picked video [item] to the activity. [index] numbers videos picked together.
    func add(_ item: PhotosPickerItem, activityId: String, index: Int) {
        let id = UUID().uuidString
        uploads.append(Upload(id: id, activityId: activityId))
        tasks[id] = Task { await run(id: id, item: item, activityId: activityId, index: index) }
    }

    /// Stops an upload and forgets it. A video the server already has, in any state, is deleted there too.
    func remove(_ id: String) {
        guard let upload = uploads.first(where: { $0.id == id }) else { return }
        uploads.removeAll { $0.id == id }
        if let task = tasks.removeValue(forKey: id) {
            // The upload deletes its video itself once it stops, as only it knows whether one was made.
            task.cancel()
        } else if let videoId = upload.videoId {
            Self.deleteOnServer(activityId: upload.activityId, videoId: videoId)
        }
    }

    private func run(id: String, item: PhotosPickerItem, activityId: String, index: Int) async {
        var file: URL?
        var videoId: String?
        defer {
            VideoUploadFiles.remove(file)
            tasks[id] = nil
        }
        do {
            guard acceptsVideos else {
                update(id) { $0.problem = .notSupported }
                return
            }
            guard let picked = try await item.loadTransferable(type: PickedVideo.self) else {
                throw KondisError("The photo library did not hand over the video")
            }
            file = picked.url
            try Task.checkCancellation()
            let reader = try TakeoutFileReader(url: picked.url)
            if let problem = videoPickProblem(size: reader.size, capabilities: capabilities) {
                update(id) { $0.problem = problem }
                return
            }
            let name = videoUploadFileName(
                fileExtension: picked.url.pathExtension,
                stamp: Int(Date().timeIntervalSince1970),
                index: index
            )
            let created = try await Self.api().createActivityVideo(activityId: activityId, filename: name, size: reader.size)
            videoId = created.video.id
            update(id) {
                $0.videoId = created.video.id
                $0.phase = VideoUploadPhase(created)
            }
            let uploader = VideoUploader(api: { try await Self.api() })
            let onEvent: @Sendable (VideoUploadEvent) async -> Void = { event in await self.apply(event, to: id) }
            let uploaded = try await uploader.upload(
                activityId: activityId,
                created,
                read: { range in try reader.read(range) },
                onEvent: onEvent
            )
            // The server has the whole file; the copy is no longer needed while it converts.
            VideoUploadFiles.remove(file)
            file = nil
            let finished = try await uploader.waitUntilProcessed(activityId: activityId, uploaded, onEvent: onEvent)
            if finished.video.status == VideoStatus.ready {
                // The video shows on the activity before its tile goes, so nothing flickers.
                _ = try? await ActivityRepository.shared.refreshDetail(id: activityId)
                uploads.removeAll { $0.id == id }
            } else {
                update(id) { $0.phase = VideoUploadPhase(finished) }
            }
        } catch {
            if isCancellation(error) || Task.isCancelled {
                if let videoId { Self.deleteOnServer(activityId: activityId, videoId: videoId) }
                return
            }
            if isHTTPStatus(error, [404]), videoId != nil {
                // Deleted elsewhere, as from the activity editor or another device.
                uploads.removeAll { $0.id == id }
                return
            }
            logFailure("Could not upload the video", error)
            if isHTTPStatus(error, [413]), let maxBytes = capabilities?.maxBytes {
                update(id) { $0.problem = .tooLarge(maxBytes: maxBytes) }
            } else {
                update(id) { $0.phase = .uploadFailed(reason: errorReason(error)) }
            }
        }
    }

    private func apply(_ event: VideoUploadEvent, to id: String) {
        update(id) { $0.phase = $0.phase.applying(event) }
    }

    private func update(_ id: String, _ change: (inout Upload) -> Void) {
        guard let index = uploads.firstIndex(where: { $0.id == id }) else { return }
        change(&uploads[index])
    }

    /// The API for the upload's requests: the session's current credentials, with the patient transport.
    private static func api() async throws -> KondisAPI {
        let api = try await AppModel.shared.api()
        return try KondisAPI(
            root: api.root,
            accessToken: api.accessToken,
            externalAccessToken: api.externalAccessToken,
            transport: transport
        )
    }

    /// Deletes a video in any state, which also drops the chunks the server has. A task of its own, so the
    /// cancelled upload that asks for it does not cancel the request.
    private static func deleteOnServer(activityId: String, videoId: String) {
        Task {
            do {
                try await AppModel.shared.api().deleteActivityImage(activityId: activityId, imageId: videoId)
            } catch {
                logFailure("Could not delete the cancelled video", error)
            }
        }
    }
}
