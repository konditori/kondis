import KondisCore
import SwiftUI
import UIKit

/// Images the API serves (photos, avatars), fetched with the session's credentials and kept in memory. The key
/// holds the server, so an image of one server never shows for another's identical path.
final class ImageLoader {
    static let shared = ImageLoader()

    private let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        // About 48 MB of decoded images, as cost is counted in bytes.
        cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()

    private var inFlight: [String: Task<Data?, Never>] = [:]

    private func cacheKey(_ path: String) -> String { "\(AppModel.shared.settings.serverUrl)|\(path)" }

    /// The image at [path] if it is already in memory.
    func cached(_ path: String) -> UIImage? {
        cache.object(forKey: cacheKey(path) as NSString)
    }

    /// The image at [path], loading it once however many views ask at the same time. Nil when it cannot be
    /// loaded; the failure is logged.
    func image(at path: String) async -> UIImage? {
        let key = cacheKey(path)
        if let image = cache.object(forKey: key as NSString) { return image }
        let task: Task<Data?, Never>
        if let running = inFlight[key] {
            task = running
        } else {
            // Not tied to the asking view: a view scrolled away must not cancel the load another view waits for.
            task = Task {
                do {
                    return try await AppModel.shared.api().data(at: path)
                } catch {
                    logFailure("Could not load image \(path)", error)
                    return nil
                }
            }
            inFlight[key] = task
        }
        let data = await task.value
        inFlight[key] = nil
        if let image = cache.object(forKey: key as NSString) { return image }
        guard let data, let image = UIImage(data: data) else { return nil }
        let pixels = image.size.width * image.scale * image.size.height * image.scale
        cache.setObject(image, forKey: key as NSString, cost: Int(pixels) * 4)
        return image
    }
}

/// An image at a path the API returned, such as a photo's preview or an avatar, loaded with the session's
/// credentials. It fills the space it is given, cropping to it unless [contentMode] is `.fit`, and shows
/// [placeholder] (the muted surface by default) until the image is there.
struct RemoteImage<Placeholder: View>: View {
    let path: String?
    var contentMode: ContentMode = .fill
    @ViewBuilder var placeholder: Placeholder

    @State private var image: UIImage?

    init(path: String?, contentMode: ContentMode = .fill, @ViewBuilder placeholder: () -> Placeholder) {
        self.path = path
        self.contentMode = contentMode
        self.placeholder = placeholder()
        _image = State(initialValue: path.flatMap { ImageLoader.shared.cached($0) })
    }

    var body: some View {
        Color.clear
            .overlay {
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .aspectRatio(contentMode: contentMode)
                } else {
                    placeholder
                }
            }
            .clipped()
            .task(id: path) {
                guard let path else {
                    image = nil
                    return
                }
                if let cached = ImageLoader.shared.cached(path) {
                    image = cached
                    return
                }
                if let loaded = await ImageLoader.shared.image(at: path) { image = loaded }
            }
    }
}

extension RemoteImage where Placeholder == Color {
    init(path: String?, contentMode: ContentMode = .fill) {
        self.init(path: path, contentMode: contentMode) { Palette.surfaceMuted }
    }
}

/// A person's profile photo in a circle, or their initials until (or instead of) one.
struct UserAvatar: View {
    let name: String?
    let avatarPath: String?
    var size: CGFloat = 44

    init(name: String?, avatarPath: String?, size: CGFloat = 44) {
        self.name = name
        self.avatarPath = avatarPath
        self.size = size
    }

    var body: some View {
        Group {
            if let avatarPath {
                RemoteImage(path: avatarPath) { InitialAvatar(name: name, size: size) }
            } else {
                InitialAvatar(name: name, size: size)
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
    }
}

/// A [SocialUser]'s avatar: their photo, or their initials.
struct Avatar: View {
    let user: SocialUser?
    var size: CGFloat = 44

    init(user: SocialUser?, size: CGFloat = 44) {
        self.user = user
        self.size = size
    }

    var body: some View {
        UserAvatar(name: user?.name, avatarPath: user?.avatarUrl, size: size)
    }
}
