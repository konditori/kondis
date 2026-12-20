import KondisCore
import SwiftUI

/// The activity editor's photos: the ones the athlete keeps, in order, the cover first, and the way into the
/// list that removes and reorders them. Nothing reaches the server until the editor is saved, as on Android.
struct EditorPhotosSection: View {
    @Binding var photos: [ActivityImage]

    var body: some View {
        Section {
            if photos.isEmpty {
                Text(tr("photo_editor_all_removed")).foregroundStyle(Palette.textMuted)
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(photos.enumerated()), id: \.element.id) { index, photo in
                            DetailPhotoThumbnail(image: photo)
                                .frame(width: 72, height: 72)
                                .clipShape(RoundedRectangle(cornerRadius: Radius.panel))
                                .overlay(alignment: .topLeading) {
                                    if index == 0 { CoverTag().padding(4) }
                                }
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel(mediaPositionLabel(photo, index: index, count: photos.count))
                        }
                    }
                }
                NavigationLink {
                    PhotoOrderEditor(photos: $photos)
                } label: {
                    Text(tr("edit_photos"))
                }
                .accessibilityIdentifier("activity-edit-photos")
            }
        } header: {
            Text(photos.contains(where: \.isVideo) ? tr("photos_and_videos") : tr("photos"))
        } footer: {
            if !photos.isEmpty { Text(tr("photo_editor_cover_hint")) }
        }
    }
}

/// The activity's photos and videos one under another, in the list's edit mode: the handle drags one to a new
/// place and the delete control removes it. The first is the cover; a video's poster frame stands for it.
struct PhotoOrderEditor: View {
    @Binding var photos: [ActivityImage]

    var body: some View {
        List {
            Section {
                ForEach(Array(photos.enumerated()), id: \.element.id) { index, photo in
                    HStack(spacing: 12) {
                        DetailPhotoThumbnail(image: photo)
                            .frame(width: 112, height: 76)
                            .clipShape(RoundedRectangle(cornerRadius: Radius.panel))
                            .overlay(alignment: .topLeading) {
                                if index == 0 { CoverTag().padding(5) }
                            }
                        if let caption = photo.caption, !caption.isEmpty {
                            Text(verbatim: caption)
                                .font(KondisFont.bodyMedium)
                                .foregroundStyle(Palette.textMuted)
                                .lineLimit(2)
                        }
                    }
                    .padding(.vertical, 4)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(mediaPositionLabel(photo, index: index, count: photos.count))
                    .accessibilityAction(
                        named: Text(photo.isVideo ? tr("remove_video_number", index + 1) : tr("remove_photo", index + 1))
                    ) {
                        photos.removeAll { $0.id == photo.id }
                    }
                    .accessibilityIdentifier("photo-order-row")
                }
                .onMove { from, to in photos.move(fromOffsets: from, toOffset: to) }
                .onDelete { offsets in photos.remove(atOffsets: offsets) }
            } footer: {
                Text(photos.isEmpty ? tr("photo_editor_all_removed") : tr("photo_editor_cover_hint"))
            }
        }
        .environment(\.editMode, .constant(.active))
        .scrollContentBackground(.hidden)
        .background(Palette.page)
        .navigationTitle(tr("edit_photos"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("photo-order-editor")
    }
}

/// The small label on the first photo, the one the map and the feed show.
private struct CoverTag: View {
    var body: some View {
        Text(tr("photo_cover"))
            .font(KondisFont.labelSmall)
            .foregroundStyle(.white)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(RoundedRectangle(cornerRadius: 5).fill(Color.black.opacity(0.7)))
    }
}
