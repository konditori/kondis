import KondisCore
import SwiftUI

/// The mark of a video among photos: a small play triangle and the video's length on a dark pill, in the bottom
/// left corner of every tile and slide that shows one. The pill is the whole signal; playing happens only in the
/// full-screen viewer.
struct VideoDurationPill: View {
    let durationMs: Int64?
    /// Smaller type and padding for thumbnails under about 100 points.
    var compact = false

    init(durationMs: Int64?, compact: Bool = false) {
        self.durationMs = durationMs
        self.compact = compact
    }

    var body: some View {
        HStack(spacing: compact ? 3 : 4) {
            Image(systemName: "play.fill")
                .font(.system(size: compact ? 7 : 9, weight: .bold))
            if let text = formatVideoDuration(milliseconds: durationMs) {
                Text(verbatim: text)
                    .font(KondisFont.custom(compact ? 11 : 12, .semibold, relativeTo: .caption2))
                    .monospacedDigit()
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, compact ? 6 : 8)
        .padding(.vertical, compact ? 2 : 3)
        .background(Capsule().fill(Color.black.opacity(0.62)))
        .fixedSize()
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(videoDurationLabel(durationMs))
    }
}

/// "Video, 1:23" for a screen reader, or "Activity video" while the length is unknown.
func videoDurationLabel(_ durationMs: Int64?) -> String {
    formatVideoDuration(milliseconds: durationMs).map { tr("video_duration", $0) } ?? tr("activity_video")
}

/// "Video 2 of 5" or "Photo 2 of 5", for one item of an activity's photos and videos.
func mediaPositionLabel(_ image: ActivityImage, index: Int, count: Int) -> String {
    image.isVideo ? tr("video_of", index + 1, count) : tr("photo_of", index + 1, count)
}

extension View {
    /// Puts the duration pill in the bottom left corner when [image] is a video.
    func videoBadge(_ image: ActivityImage, compact: Bool = false) -> some View {
        overlay(alignment: .bottomLeading) {
            if image.isVideo {
                VideoDurationPill(durationMs: image.durationMs, compact: compact)
                    .padding(compact ? 6 : 8)
                    .accessibilityHidden(true)
            }
        }
    }
}

/// The 3-point accent bar along the bottom edge of an upload tile. It fills left to right with [fraction]; with no
/// measure a short segment sweeps across instead, or, with Reduce Motion, the bar rests half lit.
struct VideoProgressBar: View {
    let fraction: Double?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sweeping = false

    var body: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            ZStack(alignment: .leading) {
                Palette.accent.opacity(0.2)
                if let fraction {
                    Palette.accent
                        .frame(width: width * min(1, max(0, fraction)))
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.35), value: fraction)
                } else if reduceMotion {
                    Palette.accent.opacity(0.5)
                } else {
                    Palette.accent
                        .frame(width: width * 0.3)
                        .offset(x: sweeping ? width : -width * 0.3)
                        .onAppear {
                            withAnimation(.linear(duration: 1.4).repeatForever(autoreverses: false)) { sweeping = true }
                        }
                }
            }
        }
        .frame(height: 3)
        .clipped()
        .accessibilityHidden(true)
    }
}
