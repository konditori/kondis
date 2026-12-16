import KondisCore
import SwiftUI
import UIKit

/// Which photo the full-screen viewer opens on.
struct PhotoViewerRequest: Identifiable, Hashable {
    let index: Int
    var id: Int { index }
}

/// The activity's photos in a row of thumbnails; a tap opens the viewer on that photo.
struct ActivityPhotoStrip: View {
    let images: [ActivityImage]
    let onOpen: (Int) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Array(images.enumerated()), id: \.element.id) { index, image in
                    Button { onOpen(index) } label: {
                        DetailPhotoThumbnail(image: image)
                            .frame(width: 96, height: 96)
                            .clipShape(RoundedRectangle(cornerRadius: Radius.panel))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(tr("photo_of", index + 1, images.count))
                }
            }
            .padding(.horizontal, 20)
        }
        .accessibilityLabel(tr("activity_photos"))
        .accessibilityIdentifier("activity-photo-strip")
    }
}

/// A photo cropped to fill its frame, over the muted surface while it loads.
struct DetailPhotoThumbnail: View {
    let image: ActivityImage

    var body: some View {
        ZStack {
            Palette.surfaceMuted
            if let path = ActivityDetailRules.thumbnailPath(image) {
                RemoteImage(path: path)
            }
        }
        .clipped()
    }
}

/// The photos full screen on black, one page per photo with a swipe between them, as the Android client's
/// ActivityPhotoViewer: a close button, the route in a corner that also leads back to the activity, and dots
/// for the page. The athlete can delete the photo on show.
struct ActivityPhotoViewer: View {
    let model: ActivityDetailModel
    let initialIndex: Int
    @Environment(\.dismiss) private var dismiss
    @State private var page: Int
    @State private var confirmingDelete = false

    init(model: ActivityDetailModel, initialIndex: Int) {
        self.model = model
        self.initialIndex = initialIndex
        _page = State(initialValue: initialIndex)
    }

    private var images: [ActivityImage] { model.activity?.images ?? [] }

    var body: some View {
        let images = images
        let track = model.activity?.track.flatMap { ActivityDetailRules.hasRoute($0) ? $0 : nil }
        ZStack {
            Color.black.ignoresSafeArea()
            TabView(selection: $page) {
                ForEach(Array(images.enumerated()), id: \.element.id) { index, image in
                    FittedRemotePhoto(image: image)
                        .padding(.top, 60)
                        .padding(.bottom, 76)
                        .tag(index)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(tr("photo_of", index + 1, images.count))
                        .accessibilityAddTraits(.isImage)
                        .accessibilityIdentifier("activity-photo-\(index + 1)")
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .ignoresSafeArea()
        }
        .overlay(alignment: .top) { topBar }
        .overlay(alignment: .bottomLeading) {
            if let track {
                Button { dismiss() } label: {
                    StaticRoutePreview(track: track)
                        .frame(width: 86, height: 86)
                        .background(Color.black)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tr("return_to_activity"))
                .accessibilityIdentifier("photo-viewer-return")
                .padding(.leading, 18)
                .padding(.bottom, 18)
            }
        }
        .overlay(alignment: .bottom) {
            if images.count > 1 { pageDots(count: images.count).padding(.bottom, 18) }
        }
        .confirmationDialog(tr("delete_photo"), isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button(tr("common_delete"), role: .destructive) { deleteCurrent() }
            Button(tr("common_cancel"), role: .cancel) {}
        } message: {
            Text(tr("delete_photo_confirmation"))
        }
        .onChange(of: images.count) { _, count in
            if count == 0 { dismiss() } else if page >= count { page = count - 1 }
        }
    }

    private var topBar: some View {
        HStack {
            viewerButton(systemImage: "xmark", label: tr("close_photos"), identifier: "photo-viewer-close") { dismiss() }
            Spacer()
            if model.isOwner, !images.isEmpty {
                viewerButton(systemImage: "trash", label: tr("delete_photo"), identifier: "photo-viewer-delete") {
                    confirmingDelete = true
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }

    private func viewerButton(
        systemImage: String,
        label: String,
        identifier: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .background(Circle().fill(Color.black.opacity(0.78)))
        }
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }

    private func pageDots(count: Int) -> some View {
        HStack(spacing: 6) {
            ForEach(0 ..< count, id: \.self) { index in
                Capsule()
                    .fill(index == page ? Palette.accent : Color.white.opacity(0.45))
                    .frame(width: index == page ? 18 : 6, height: 6)
            }
        }
        .animation(.easeOut(duration: 0.2), value: page)
        .accessibilityHidden(true)
    }

    private func deleteCurrent() {
        guard images.indices.contains(page) else { return }
        let imageId = images[page].id
        Task { await model.deletePhoto(imageId) }
    }
}

/// A photo from the API, whole and fitted to the screen, with its caption. It comes through the same cache as
/// RemoteImage, but is fitted rather than cropped and says when it cannot be loaded.
private struct FittedRemotePhoto: View {
    let image: ActivityImage
    @State private var loaded: UIImage?
    @State private var failed = false

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            Group {
                if let loaded {
                    Image(uiImage: loaded).resizable().scaledToFit()
                } else if failed {
                    Image(systemName: "photo").font(.largeTitle).foregroundStyle(.white.opacity(0.5))
                } else {
                    ProgressView().tint(.white)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if let caption = image.caption, !caption.trimmingCharacters(in: .whitespaces).isEmpty {
                Text(verbatim: caption)
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.black.opacity(0.65))
            }
        }
        .task(id: ActivityDetailRules.displayPath(image)) {
            guard let path = ActivityDetailRules.displayPath(image) else {
                failed = true
                return
            }
            if let image = await ImageLoader.shared.image(at: path) {
                loaded = image
            } else if !Task.isCancelled {
                failed = true
            }
        }
    }
}
