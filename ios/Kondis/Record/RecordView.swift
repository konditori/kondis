import KondisCore
import SwiftUI
import UIKit

/// A GPS activity on the record tab: a live map of the route with the clock, distance and pace below it, then
/// the review of the finished activity before it is saved.
struct RecordView: View {
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator
    @State private var mapState = LiveMapState()
    /// Back to the choice of what to record; nil once a recording has started.
    var onBack: (() -> Void)?

    var body: some View {
        @Bindable var manager = app.recording
        let mode = manager.mode
        Group {
            if mode == .saving || mode == .saved {
                PostRecordingView(manager: manager, units: app.units)
            } else {
                LiveRecordingView(manager: manager, units: app.units, mapState: mapState, onBack: onBack)
                    .toolbar(.hidden, for: .navigationBar)
            }
        }
        .onAppear { manager.screenAppeared() }
        .onDisappear { manager.screenDisappeared() }
        .actionErrorAlert($manager.shareError)
        .onChange(of: manager.savedActivityId, initial: true) { _, id in
            guard let id else { return }
            manager.consumeSavedActivity()
            navigator.show(.home, path: [.activity(id: id)])
        }
    }
}

// MARK: - Live

private struct LiveRecordingView: View {
    let manager: RecordingManager
    let units: UnitSystem
    let mapState: LiveMapState
    let onBack: (() -> Void)?

    var body: some View {
        // Not manager.recording: that changes every second, and only the panel shows the time.
        let route = manager.route
        let location = route.recent.last ?? manager.gpsFix
        VStack(spacing: 0) {
            ZStack(alignment: .topTrailing) {
                LiveRouteMap(
                    route: route,
                    location: location,
                    heading: courseBearing(route.recent),
                    state: mapState
                )
                .ignoresSafeArea(edges: .top)
                RecordMapControls(mapState: mapState)
                    .padding(12)
            }
            // The map hides the navigation bar, so the way back sits on the map like its other controls.
            .overlay(alignment: .topLeading) {
                if let onBack {
                    RecordMapButton(label: tr("back"), action: onBack) {
                        Image(systemName: "chevron.backward")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(Palette.text)
                    }
                    .padding(12)
                    .accessibilityIdentifier("record-back")
                }
            }
            .frame(maxHeight: .infinity)
            RecordPanel(manager: manager, units: units, location: location)
        }
        .background(Palette.surfaceMuted)
    }
}

private struct RecordMapControls: View {
    let mapState: LiveMapState

    var body: some View {
        VStack(spacing: 8) {
            RecordMapButton(
                label: mapState.headingUp ? tr("map_switch_north_up") : tr("map_switch_heading_up"),
                action: { mapState.headingUp.toggle() }
            ) {
                RecordCompassNeedle(rotation: -mapState.cameraHeading, active: mapState.headingUp)
            }
            .accessibilityIdentifier("record-map-orientation")
            if !mapState.following {
                RecordMapButton(label: tr("map_follow_me"), action: { mapState.following = true }) {
                    Image(systemName: "location.fill")
                        .font(.system(size: 17))
                        .foregroundStyle(Palette.text)
                }
                .accessibilityIdentifier("record-map-follow")
            }
        }
    }
}

private struct RecordMapButton<Content: View>: View {
    let label: String
    let action: () -> Void
    @ViewBuilder let content: Content

    var body: some View {
        Button(action: action) {
            content
                .frame(width: 44, height: 44)
                .background(RoundedRectangle(cornerRadius: Radius.control).fill(Palette.surface))
                .overlay(RoundedRectangle(cornerRadius: Radius.control).stroke(Palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// North half in orange. The needle turns with the map so it always points north.
private struct RecordCompassNeedle: View {
    let rotation: Double
    let active: Bool

    var body: some View {
        let north = Palette.accent
        let south = active ? Palette.borderStrong : Palette.border
        let pivot = Palette.text
        Canvas { context, size in
            let centerX = size.width / 2
            let centerY = size.height / 2
            let halfWidth = size.width * 0.22
            var northPath = Path()
            northPath.move(to: CGPoint(x: centerX, y: 0))
            northPath.addLine(to: CGPoint(x: centerX + halfWidth, y: centerY))
            northPath.addLine(to: CGPoint(x: centerX - halfWidth, y: centerY))
            northPath.closeSubpath()
            var southPath = Path()
            southPath.move(to: CGPoint(x: centerX, y: size.height))
            southPath.addLine(to: CGPoint(x: centerX + halfWidth, y: centerY))
            southPath.addLine(to: CGPoint(x: centerX - halfWidth, y: centerY))
            southPath.closeSubpath()
            context.fill(northPath, with: .color(north))
            context.fill(southPath, with: .color(south))
            context.fill(
                Path(ellipseIn: CGRect(x: centerX - 1.6, y: centerY - 1.6, width: 3.2, height: 3.2)),
                with: .color(pivot)
            )
        }
        .frame(width: 22, height: 22)
        .rotationEffect(.degrees(rotation))
    }
}

private struct RecordPanel: View {
    let manager: RecordingManager
    let units: UnitSystem
    let location: TrackPoint?

    var body: some View {
        let recording = manager.recording
        let paused = recording.mode == .paused
        let sport = recording.mode == .idle ? manager.sport : recording.sport
        // Live pace means nothing while standing still, so a pause shows the average instead.
        let speed = paused ? recording.averageSpeedMetersPerSecond : recording.recentSpeedMetersPerSecond()
        let pace: StatItem = switch (ActivityDetailRules.isCycling(sport), paused) {
        case (true, true): StatItem(label: tr("average_speed"), value: formatSpeed(speed, units: units))
        case (true, false): StatItem(label: tr("speed"), value: formatSpeed(speed, units: units))
        case (false, true): StatItem(label: tr("average_pace"), value: formatPace(speed, units: units))
        case (false, false): StatItem(label: tr("pace"), value: formatPace(speed, units: units))
        }
        VStack(alignment: .leading, spacing: 0) {
            RecordStatusLine(mode: recording.mode, sport: sport, location: location)
            Text(verbatim: formatDuration(Double(recording.elapsedSeconds)))
                .font(KondisFont.displayLarge)
                .foregroundStyle(paused ? Palette.textMuted : Palette.text)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .padding(.top, 2)
                .accessibilityIdentifier("record-elapsed")
            Hairline().padding(.top, 10)
            StatStrip(
                stats: [
                    StatItem(label: tr("distance"), value: formatDistance(recording.distanceMeters, units: units)),
                    pace,
                ],
                valueSize: 34,
                edgePadding: 0
            )
            Hairline()
            RecordActions(manager: manager)
                .padding(.top, 16)
        }
        .padding(.horizontal, 20)
        .padding(.top, 14)
        .padding(.bottom, 16)
        .background(Palette.surface.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Hairline() }
    }
}

private struct RecordStatusLine: View {
    let mode: RecordingMode
    let sport: String
    let location: TrackPoint?

    var body: some View {
        let gps = gpsStatus
        HStack(spacing: 0) {
            // Before the start, the sport picker below already names the sport.
            if let status {
                Circle().fill(status.color).frame(width: 8, height: 8)
                Text(verbatim: "\(status.text), \(sportLabel(sport).lowercased())")
                    .font(KondisFont.labelLarge)
                    .lineLimit(1)
                    .padding(.leading, 8)
            }
            Spacer(minLength: 8)
            Circle().fill(gps.color).frame(width: 6, height: 6)
            Text(gps.text)
                .font(KondisFont.labelMedium)
                .foregroundStyle(Palette.textMuted)
                .lineLimit(1)
                .padding(.leading, 6)
                .accessibilityIdentifier("record-gps")
        }
    }

    private var gpsStatus: (text: String, color: Color) {
        guard let location else { return (tr("looking_for_gps"), Palette.warning) }
        if location.accuracyMeters > 30 { return (tr("gps_signal_weak"), Palette.warning) }
        return (tr("gps_ready"), Palette.success)
    }

    private var status: (text: String, color: Color)? {
        switch mode {
        case .recording: (tr("recording_status_recording"), Palette.accent)
        case .paused: (tr("paused"), Palette.borderStrong)
        case .idle, .saving, .saved, .error: nil
        }
    }
}

private struct RecordActions: View {
    let manager: RecordingManager

    var body: some View {
        let access = manager.locationAccess
        let accessMissing = access == .denied || access == .reducedAccuracy
        switch manager.mode {
        case .idle:
            VStack(spacing: 10) {
                ActivityTypePicker(selectedSport: manager.sport, onSportChange: { manager.setSport($0) })
                if accessMissing { RecordLocationNotice(access: access) }
                Button {
                    manager.start()
                } label: {
                    actionLabel(tr("recording_start"), systemImage: "play.fill")
                }
                .buttonStyle(.kondis)
                .disabled(accessMissing)
                .accessibilityIdentifier("record-start")
            }
        case .recording:
            HStack(spacing: 10) {
                Button {
                    manager.pause()
                } label: {
                    actionLabel(tr("pause"), systemImage: "pause.fill")
                }
                .buttonStyle(.kondisSecondary)
                .accessibilityIdentifier("record-pause")
                Button {
                    manager.shareLive()
                } label: {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 18, weight: .medium))
                        .frame(height: 56)
                }
                .buttonStyle(.kondisSecondary)
                .frame(width: 56)
                .accessibilityLabel(tr("share_live_tracking"))
                .accessibilityIdentifier("record-share-live")
            }
        case .paused:
            VStack(spacing: 10) {
                if accessMissing { RecordLocationNotice(access: access) }
                HStack(spacing: 10) {
                    Button {
                        manager.resume()
                    } label: {
                        actionLabel(tr("resume"), systemImage: "play.fill")
                    }
                    .buttonStyle(.kondisSecondary)
                    .disabled(accessMissing)
                    .accessibilityIdentifier("record-resume")
                    Button {
                        manager.finish()
                    } label: {
                        actionLabel(tr("finish"), systemImage: "stop.fill")
                    }
                    .buttonStyle(.kondis)
                    .disabled(manager.route.recent.isEmpty)
                    .accessibilityIdentifier("record-finish")
                }
                // The only way out without a GPS fix, when there is nothing to finish.
                DiscardRecordingButton(manager: manager)
            }
        case .error:
            VStack(alignment: .leading, spacing: 12) {
                Text(manager.recording.errorMessage ?? tr("recording_failed"))
                    .font(KondisFont.bodyLarge)
                    .foregroundStyle(Palette.danger)
                    .accessibilityIdentifier("record-error")
                Button(tr("dismiss")) { manager.reset() }
                    .buttonStyle(.kondisSecondary)
            }
        case .saving, .saved:
            // These modes show the review instead of this panel.
            EmptyView()
        }
    }

    private func actionLabel(_ title: String, systemImage: String) -> some View {
        Label(title, systemImage: systemImage)
            .font(KondisFont.titleMedium)
            .frame(height: 56)
    }
}

/// Discards the recording after a question.
private struct DiscardRecordingButton: View {
    let manager: RecordingManager
    @State private var confirming = false

    var body: some View {
        Button(tr("discard_activity"), role: .destructive) { confirming = true }
            .font(KondisFont.labelLarge)
            .foregroundStyle(Palette.danger)
            .frame(maxWidth: .infinity, minHeight: 44)
            .accessibilityIdentifier("record-discard")
            .alert(tr("discard_activity"), isPresented: $confirming) {
                Button(tr("discard"), role: .destructive) { manager.discard() }
                Button(tr("keep_activity"), role: .cancel) {}
            } message: {
                Text(tr("discard_activity_confirmation"))
            }
    }
}

/// Why recording cannot start, with the way to fix it: location access or precise location is off.
private struct RecordLocationNotice: View {
    let access: LocationAccess
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(access == .reducedAccuracy ? tr("precise_location_needed") : tr("location_access_needed"))
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
            Button(tr("open_settings")) {
                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
            .font(KondisFont.labelLarge)
            .foregroundStyle(Palette.accentText)
            .accessibilityIdentifier("record-open-settings")
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: Radius.panel).fill(Palette.warningSoft))
        .accessibilityIdentifier("record-location-notice")
    }
}

// MARK: - Review

/// The route on the review. A view of its own, so typing a title does not build the track again.
private struct RecordedRoute: View {
    let manager: RecordingManager

    var body: some View {
        StaticRoutePreview(track: manager.recording.track)
    }
}

/// The finished recording: its route, distance and time, a title, and saving or discarding it.
private struct PostRecordingView: View {
    let manager: RecordingManager
    let units: UnitSystem

    var body: some View {
        let recording = manager.recording
        let saved = recording.mode == .saved
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if recording.points.count > 1 {
                    RecordedRoute(manager: manager)
                        .frame(height: 260)
                        .frame(maxWidth: .infinity)
                    Hairline()
                } else {
                    Text(tr("no_gps_trace"))
                        .font(KondisFont.bodyLarge)
                        .foregroundStyle(Palette.textMuted)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 24)
                }
                VStack(spacing: 0) {
                    StatStrip(
                        stats: [
                            StatItem(label: tr("distance"), value: formatDistance(recording.distanceMeters, units: units)),
                            StatItem(label: tr("time"), value: formatDuration(Double(recording.elapsedSeconds))),
                        ],
                        valueSize: 28,
                        horizontalPadding: 20
                    )
                    Hairline()
                }
                .background(Palette.surface)
                LabeledField(label: tr("activity_title")) {
                    TextField(
                        tr("activity_title"),
                        text: Binding(get: { manager.title }, set: { manager.setTitle($0) })
                    )
                    .submitLabel(.done)
                    .disabled(manager.uploading || saved)
                    .accessibilityIdentifier("record-title")
                }
                .padding(20)
                status(saved: saved)
                    .padding(.horizontal, 20)
            }
            .padding(.bottom, 28)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(saved ? tr("activity_saved") : tr("save_activity"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if saved, !manager.uploading {
                    Button(tr("done")) { manager.reset() }
                        .accessibilityIdentifier("record-done")
                }
            }
        }
    }

    @ViewBuilder
    private func status(saved: Bool) -> some View {
        if manager.uploading {
            HStack(spacing: 12) {
                ProgressView()
                Text(tr("uploading_activity")).font(KondisFont.bodyLarge)
            }
            .accessibilityIdentifier("record-uploading")
        } else if saved {
            HStack(spacing: 10) {
                Image(systemName: "checkmark").foregroundStyle(Palette.success)
                Text(tr("saved_will_upload_when_reachable")).font(KondisFont.bodyLarge)
            }
            .accessibilityIdentifier("record-saved")
        } else {
            VStack(spacing: 4) {
                if let message = manager.recording.errorMessage {
                    Text(message)
                        .font(KondisFont.bodyLarge)
                        .foregroundStyle(Palette.danger)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.bottom, 8)
                        .accessibilityIdentifier("record-save-error")
                }
                Button {
                    manager.saveReview()
                } label: {
                    Text(tr("save_activity"))
                        .font(KondisFont.titleMedium)
                        .frame(height: 56)
                }
                .buttonStyle(.kondis)
                .accessibilityIdentifier("record-save")
                DiscardRecordingButton(manager: manager)
            }
        }
    }
}
