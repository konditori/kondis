import KondisCore
import SwiftUI

/// One photo of an activity, its caption over the bottom edge on a dark scrim. A video shows its poster frame
/// with the duration pill; it plays only in the full-screen viewer.
struct ActivityImageSlide: View {
    let image: ActivityImage
    var showsCaption = true

    var body: some View {
        RemoteImage(path: ActivityDetailRules.displayPath(image))
            .overlay(alignment: .bottomLeading) {
                VStack(alignment: .leading, spacing: 0) {
                    if image.isVideo {
                        VideoDurationPill(durationMs: image.durationMs).padding(8)
                    }
                    if showsCaption { PhotoCaption(image: image) }
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(image.caption ?? (image.isVideo ? tr("activity_video") : tr("activity_photo")))
            .accessibilityValue(image.isVideo ? videoDurationLabel(image.durationMs) : "")
            .accessibilityAddTraits(image.isVideo ? [] : .isImage)
    }
}

/// A photo's or video's caption over its bottom edge, on a dark scrim; nothing without one.
struct PhotoCaption: View {
    let image: ActivityImage

    var body: some View {
        if let caption = image.caption, !caption.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Text(verbatim: caption)
                .font(KondisFont.bodyMedium)
                .foregroundStyle(.white)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.black.opacity(0.65))
        }
    }
}
