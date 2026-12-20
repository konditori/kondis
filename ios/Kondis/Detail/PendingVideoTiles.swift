import Foundation
import KondisCore
import SwiftUI

/// The owner's videos on their way to the activity, one tile each, under the activity's photos: where the upload
/// or the server's conversion stands, with the accent bar filling along the bottom edge, and a way to stop it.
/// A video that failed shows why, with a way to remove it.
struct PendingVideoTiles: View {
    let activityId: String
    /// The ids of the photos and videos the activity shows: a video the live update brought in already has no
    /// tile, though its upload has yet to notice it is ready.
    let shownIds: Set<String>
    private let center = VideoUploadCenter.shared

    var body: some View {
        let uploads = center.uploads(for: activityId).filter { upload in
            upload.videoId.map { !shownIds.contains($0) } ?? true
        }
        if !uploads.isEmpty {
            VStack(spacing: 8) {
                ForEach(uploads) { upload in
                    PendingVideoTile(upload: upload) { center.remove(upload.id) }
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 16)
            .accessibilityIdentifier("pending-video-tiles")
        }
    }
}

private struct PendingVideoTile: View {
    let upload: VideoUploadCenter.Upload
    let onRemove: () -> Void

    var body: some View {
        let failed = upload.isFailed
        HStack(spacing: 12) {
            Image(systemName: failed ? "exclamationmark.triangle" : "film")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(failed ? Palette.danger : Palette.textMuted)
                .frame(width: 40, height: 40)
                .background(RoundedRectangle(cornerRadius: Radius.control).fill(Palette.surface.opacity(failed ? 0.55 : 1)))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(KondisFont.labelLarge)
                    .monospacedDigit()
                    .foregroundStyle(failed ? Palette.danger : Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail {
                    Text(verbatim: detail)
                        .font(KondisFont.bodySmall)
                        .foregroundStyle(Palette.textMuted)
                        .lineLimit(3)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if failed {
                Button(tr("remove_video"), action: onRemove)
                    .font(KondisFont.labelLarge)
                    .foregroundStyle(Palette.danger)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("pending-video-remove")
            } else {
                Button(action: onRemove) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Palette.textMuted)
                        .frame(width: 30, height: 30)
                        .background(Circle().fill(Palette.surface))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tr("cancel_video_upload"))
                .accessibilityIdentifier("pending-video-cancel")
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .padding(.vertical, 10)
        .padding(.bottom, failed ? 0 : 3)
        .background(failed ? Palette.dangerSoft : Palette.surfaceMuted)
        .overlay(alignment: .bottom) {
            if !failed { VideoProgressBar(fraction: upload.phase.fraction) }
        }
        .clipShape(RoundedRectangle(cornerRadius: Radius.panel))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pending-video-tile")
    }

    private var title: String {
        switch upload.problem {
        case let .tooLarge(maxBytes)?:
            return tr("video_too_large", ByteCountFormatter.string(fromByteCount: maxBytes, countStyle: .file))
        case .notSupported?:
            return tr("videos_not_supported")
        case nil:
            break
        }
        switch upload.phase {
        case .preparing:
            return tr("uploading_video", 0)
        case .uploading:
            return tr("uploading_video", upload.phase.percent ?? 0)
        case .processing, .ready:
            if let percent = upload.phase.percent { return tr("processing_video_progress", percent) }
            return tr("processing_video")
        case .processingFailed:
            return tr("video_processing_failed")
        case .uploadFailed:
            return tr("could_not_upload_video")
        }
    }

    private var detail: String? {
        guard upload.problem == nil else { return nil }
        switch upload.phase {
        case let .processingFailed(detail): return detail
        case let .uploadFailed(reason): return reason
        default: return nil
        }
    }
}
