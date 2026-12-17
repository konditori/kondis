import KondisCore
import SwiftUI

/// One photo of an activity, its caption over the bottom edge on a dark scrim.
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
        RemoteImage(path: slidePath(image), contentMode: contentMode)
            .overlay(alignment: .bottomLeading) {
                if showsCaption, let caption = image.caption, !caption.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(caption)
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Color.black.opacity(0.65))
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: roundedCorners ? 12 : 0))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(image.caption ?? tr("activity_photo"))
            .accessibilityAddTraits(.isImage)
    }
}
