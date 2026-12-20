import AVFoundation
import AVKit
import KondisCore
import SwiftUI

/// One video in the full-screen viewer: its poster frame with a play button until the athlete starts it, then the
/// system player with its own controls. Nothing plays by itself; the video pauses when the viewer moves to another
/// page or closes.
struct ActivityVideoPage: View {
    let image: ActivityImage
    /// Whether this is the page on show.
    let isCurrent: Bool
    @State private var player: AVPlayer?
    @State private var starting = false
    @State private var failed = false
    /// [isCurrent] as it is now, for a play request that finishes after the page was swiped away.
    @State private var onScreen = false

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            if let player {
                VideoPlayer(player: player)
                    .accessibilityIdentifier("activity-video-player")
            } else {
                poster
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
        }
        .onAppear { onScreen = isCurrent }
        .onChange(of: isCurrent) { _, current in
            onScreen = current
            if !current { player?.pause() }
        }
        .onDisappear {
            onScreen = false
            player?.pause()
        }
    }

    private var poster: some View {
        ZStack {
            RemoteImage(path: ActivityDetailRules.displayPath(image), contentMode: .fit) { Color.clear }
            if failed {
                Image(systemName: "exclamationmark.triangle")
                    .font(.largeTitle)
                    .foregroundStyle(.white.opacity(0.6))
                    .accessibilityHidden(true)
            } else {
                Button { Task { await play() } } label: {
                    ZStack {
                        Circle().fill(Color.black.opacity(0.62))
                        if starting {
                            ProgressView().tint(.white)
                        } else {
                            Image(systemName: "play.fill")
                                .font(.system(size: 26, weight: .semibold))
                                .foregroundStyle(.white)
                                .offset(x: 2)
                        }
                    }
                    .frame(width: 68, height: 68)
                }
                .buttonStyle(.plain)
                .disabled(starting)
                .accessibilityLabel(tr("play_video"))
                .accessibilityValue(videoDurationLabel(image.durationMs))
                .accessibilityIdentifier("activity-video-play")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// Opens the video with the session's credentials, which the player sends with every request it makes for
    /// the file (it asks for ranges as it seeks). Only a path on the signed-in server gets them.
    private func play() async {
        guard !starting, player == nil else { return }
        starting = true
        defer { starting = false }
        do {
            let api = try await AppModel.shared.api()
            guard let path = ActivityDetailRules.videoPath(image), let url = api.resolve(path) else {
                failed = true
                return
            }
            let headers = KondisAPI.authHeaders(accessToken: api.accessToken, externalAccessToken: api.externalAccessToken)
            let asset = AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": headers])
            let player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
            self.player = player
            // The athlete asked for it; a page swiped away while the request ran stays paused.
            if onScreen { player.play() }
        } catch {
            guard !isCancellation(error) else { return }
            logFailure("Could not open the video", error)
            failed = true
        }
    }
}
