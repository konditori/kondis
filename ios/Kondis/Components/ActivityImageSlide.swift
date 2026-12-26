import KondisCore
import SwiftUI

/// One photo of an activity, its caption over the bottom edge on a dark scrim. A video shows its poster frame
/// with the duration pill; it plays only in the full-screen viewer.
struct ActivityImageSlide: View {
    let image: ActivityImage
    var contentMode: ContentMode = .fill
    var roundedCorners = true
    var showsCaption = true

    init(
        image: ActivityImage,
        contentMode: ContentMode = .fill,
        roundedCorners: Bool = true,
        showsCaption: Bool = true
    ) {
        self.image = image
        self.contentMode = contentMode
        self.roundedCorners = roundedCorners
        self.showsCaption = showsCaption
    }

    var body: some View {
        RemoteImage(path: ActivityDetailRules.displayPath(image), contentMode: contentMode)
            .overlay(alignment: .bottomLeading) {
                VStack(alignment: .leading, spacing: 0) {
                    if image.isVideo {
                        VideoDurationPill(durationMs: image.durationMs).padding(8)
                    }
                    if showsCaption, let caption = image.caption,
                       !caption.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text(caption)
                            .font(KondisFont.bodyMedium)
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(Color.black.opacity(0.65))
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: roundedCorners ? 12 : 0))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(image.caption ?? (image.isVideo ? tr("activity_video") : tr("activity_photo")))
            .accessibilityValue(image.isVideo ? videoDurationLabel(image.durationMs) : "")
            .accessibilityAddTraits(image.isVideo ? [] : .isImage)
    }
}
