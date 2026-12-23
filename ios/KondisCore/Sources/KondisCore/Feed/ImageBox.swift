import Foundation

/// The space an image is cropped to fill, in pixels. Sides are rounded up to a multiple of [step], so layouts a
/// few pixels apart share one decoded image.
public struct ImageBox: Hashable, Sendable {
    public static let step = 128

    public let width: Int
    public let height: Int

    /// Nil for a view that has no size yet.
    public init?(width: Double, height: Double, scale: Double) {
        guard width > 0, height > 0, scale > 0 else { return nil }
        self.width = Self.rounded(width * scale)
        self.height = Self.rounded(height * scale)
    }

    /// The longer side to decode an image at so that, scaled to fill the box, no side is stretched. Never more
    /// than the image has.
    public func longerSide(ofImageWidth imageWidth: Int, height imageHeight: Int) -> Int {
        guard imageWidth > 0, imageHeight > 0 else { return max(width, height) }
        let longer = max(imageWidth, imageHeight)
        let scale = max(Double(width) / Double(imageWidth), Double(height) / Double(imageHeight))
        return min(longer, Int((Double(longer) * scale).rounded(.up)))
    }

    private static func rounded(_ pixels: Double) -> Int {
        Int((pixels / Double(step)).rounded(.up)) * step
    }
}
