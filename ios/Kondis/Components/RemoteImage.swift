import ImageIO
import KondisCore
import SwiftUI
import UIKit

/// Images the API serves (photos, avatars), fetched with the session's credentials. Decoded images are kept in
/// memory at about the size they are shown at, and the files on disk for as long as the server allows. The key
/// holds the server, so an image of one server never shows for another's identical path.
final class ImageLoader {
    static let shared = ImageLoader()

    /// The longest side of an image shown whole, in pixels. The server's previews are 1440.
    nonisolated static let largestSide = 2048

    private let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        // About 48 MB of decoded images, as cost is counted in bytes.
        cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()

    /// The image files. The cache all other requests share is too small to keep photos.
    private let files: URLCache
    private let transport: URLSessionTransport
    private var inFlight: [String: Task<UIImage?, Never>] = [:]

    init() {
        let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("Images", isDirectory: true)
        files = URLCache(memoryCapacity: 4 * 1024 * 1024, diskCapacity: 200 * 1024 * 1024, directory: directory)
        transport = URLSessionTransport(cache: files)
    }

    private func cacheKey(_ path: String, _ box: ImageBox?) -> String {
        let size = box.map { "\($0.width)x\($0.height)" } ?? "whole"
        return "\(AppModel.shared.settings.serverUrl)|\(path)|\(size)"
    }

    /// The image at [path], decoded to fill [box], or whole without one, if it is already in memory.
    func cached(_ path: String, filling box: ImageBox? = nil) -> UIImage? {
        cache.object(forKey: cacheKey(path, box) as NSString)
    }

    /// The image at [path], decoded to fill [box], or whole without one. However many views ask at the same time,
    /// it loads once. Nil when it cannot be loaded; the failure is logged.
    func image(at path: String, filling box: ImageBox? = nil) async -> UIImage? {
        let key = cacheKey(path, box)
        if let image = cache.object(forKey: key as NSString) { return image }
        if let running = inFlight[key] { return await running.value }
        // Not tied to the asking view: a view scrolled away must not cancel the load another view waits for.
        let task = Task<UIImage?, Never> {
            defer { inFlight[key] = nil }
            guard let data = await data(at: path), let image = await Self.decode(data, filling: box) else { return nil }
            let pixels = image.size.width * image.scale * image.size.height * image.scale
            cache.setObject(image, forKey: key as NSString, cost: Int(pixels) * 4)
            return image
        }
        inFlight[key] = task
        return await task.value
    }

    /// Forgets every image, when a session starts or ends: they were readable to one account only.
    func clear() {
        cache.removeAllObjects()
        files.removeAllCachedResponses()
    }

    private func data(at path: String) async -> Data? {
        do {
            let api = try await AppModel.shared.api()
            return try await KondisAPI(
                root: api.root,
                accessToken: api.accessToken,
                externalAccessToken: api.externalAccessToken,
                transport: transport
            ).data(at: path)
        } catch {
            logFailure("Could not load image \(path)", error)
            return nil
        }
    }

    /// Decodes at the size [box] needs, off the main actor, so drawing the image costs the main thread nothing.
    @concurrent
    nonisolated static func decode(_ data: Data, filling box: ImageBox?) async -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        else { return nil }
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        var width = properties?[kCGImagePropertyPixelWidth] as? Int ?? 0
        var height = properties?[kCGImagePropertyPixelHeight] as? Int ?? 0
        // Orientations 5 to 8 lie on their side, and the thumbnail comes upright.
        if let orientation = properties?[kCGImagePropertyOrientation] as? Int, orientation > 4 { swap(&width, &height) }
        let longerSide = box?.longerSide(ofImageWidth: width, height: height) ?? largestSide
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: longerSide,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}

/// An image at a path the API returned, such as a photo's preview or an avatar, loaded with the session's
/// credentials. It fills the space it is given, cropping to it unless [contentMode] is `.fit`, and shows
/// [placeholder] (the muted surface by default) until the image is there.
struct RemoteImage<Placeholder: View>: View {
    let path: String?
    var contentMode: ContentMode = .fill
    @ViewBuilder var placeholder: Placeholder

    @Environment(\.displayScale) private var displayScale
    @State private var image: UIImage?

    init(path: String?, contentMode: ContentMode = .fill, @ViewBuilder placeholder: () -> Placeholder) {
        self.path = path
        self.contentMode = contentMode
        self.placeholder = placeholder()
    }

    var body: some View {
        GeometryReader { proxy in
            let request = request(for: proxy.size)
            ZStack {
                // An image still in memory shows from the first frame, before the task below runs.
                if let image = image ?? request.flatMap({ ImageLoader.shared.cached($0.path, filling: $0.box) }) {
                    Image(uiImage: image)
                        .resizable()
                        .aspectRatio(contentMode: contentMode)
                } else {
                    placeholder
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
            .task(id: request) {
                guard let request else {
                    if path == nil { image = nil }
                    return
                }
                if let loaded = await ImageLoader.shared.image(at: request.path, filling: request.box) { image = loaded }
            }
        }
        .clipped()
    }

    /// What to load for a view of [size], or nil without a path or before the view has a size. A fitted image is
    /// shown nearly full screen and loads whole.
    private func request(for size: CGSize) -> ImageRequest? {
        guard let path else { return nil }
        if contentMode == .fit { return ImageRequest(path: path, box: nil) }
        return ImageBox(width: size.width, height: size.height, scale: displayScale).map { ImageRequest(path: path, box: $0) }
    }
}

private struct ImageRequest: Hashable {
    let path: String
    let box: ImageBox?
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
