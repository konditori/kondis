import KondisCore
import MapKit
import SwiftUI

/// Camera mode for the live map, shared with the controls drawn over it.
@Observable
final class LiveMapState {
    /// The camera tracks the athlete. Moving the map by hand turns this off until re-centred.
    var following = true
    /// Direction of travel points up. Off means north up.
    var headingUp = true
    /// The camera's heading in degrees, for the compass.
    var cameraHeading: Double = 0
}

/// Live recording map. The camera glides between one-second fixes so movement looks continuous, and in
/// heading-up mode the map turns with the direction of travel.
struct LiveRouteMap: View {
    let route: LiveRoute
    let location: TrackPoint?
    let heading: Float?
    let state: LiveMapState

    @State private var position: MapCameraPosition = .userLocation(fallback: .automatic)
    /// The last accepted heading, so small wobbles and stops don't rotate the map.
    @State private var stableHeading: Double?
    @State private var memo = CameraMemo()

    /// About zoom level 17 on a phone.
    fileprivate static let followDistance: Double = 900
    /// Ignore heading changes smaller than this so the map doesn't wobble on GPS noise.
    private static let headingDeadband: Double = 4
    private static let glideSeconds = 0.95
    private static let casingStyle = StrokeStyle(lineWidth: 9, lineCap: .round, lineJoin: .round)
    private static let lineStyle = StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round)

    var body: some View {
        let settled = route.settled.map { CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude) }
        let recent = route.recent.map { CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude) }
        Map(position: $position, interactionModes: [.pan, .zoom, .rotate]) {
            // Both casings first, so neither covers the other line where the two meet.
            if settled.count > 1 {
                MapPolyline(coordinates: settled).stroke(Color.white, style: Self.casingStyle)
            }
            if recent.count > 1 {
                MapPolyline(coordinates: recent).stroke(Color.white, style: Self.casingStyle)
            }
            if settled.count > 1 {
                MapPolyline(coordinates: settled).stroke(Palette.routeOnMap, style: Self.lineStyle)
            }
            if recent.count > 1 {
                MapPolyline(coordinates: recent).stroke(Palette.routeOnMap, style: Self.lineStyle)
            }
            if let location {
                Annotation(
                    tr("you"),
                    coordinate: CLLocationCoordinate2D(latitude: location.latitude, longitude: location.longitude),
                    anchor: .center
                ) {
                    LiveLocationMarker(heading: heading, state: state)
                }
                .annotationTitles(.hidden)
            }
        }
        .mapStyle(.standard(pointsOfInterest: .excludingAll))
        // The record screen draws its own compass and re-centre button.
        .mapControls {}
        .onMapCameraChange(frequency: .continuous) { context in
            state.cameraHeading = context.camera.heading
        }
        .onMapCameraChange(frequency: .onEnd) { context in
            // Keep the athlete's own zoom when following.
            memo.distance = context.camera.distance
            memo.center = context.camera.centerCoordinate
        }
        .onChange(of: position.positionedByUser) { _, byUser in
            if byUser { state.following = false }
        }
        .onChange(of: heading) { _, newHeading in
            guard let newHeading else { return }
            let value = Double(newHeading)
            if let current = stableHeading, abs(shortestTurn(from: current, to: value)) < Self.headingDeadband { return }
            stableHeading = value
        }
        .onChange(of: target) { moveCamera(animated: true) }
        .onAppear { moveCamera(animated: false) }
        .accessibilityIdentifier("record-map")
    }

    private var target: LiveCameraTarget {
        LiveCameraTarget(
            latitude: location?.latitude,
            longitude: location?.longitude,
            heading: stableHeading,
            headingUp: state.headingUp,
            following: state.following
        )
    }

    private func moveCamera(animated: Bool) {
        let cameraHeading = state.headingUp ? (stableHeading ?? state.cameraHeading) : 0
        var center: CLLocationCoordinate2D
        if state.following || !memo.positioned, let location {
            center = CLLocationCoordinate2D(latitude: location.latitude, longitude: location.longitude)
            if state.headingUp, stableHeading != nil {
                // Put the athlete lower on the screen so more of the road ahead shows.
                let ahead = offsetCoordinate(
                    fromLatitude: location.latitude,
                    longitude: location.longitude,
                    bearing: cameraHeading,
                    meters: memo.distance * 0.1
                )
                center = CLLocationCoordinate2D(latitude: ahead.latitude, longitude: ahead.longitude)
            }
        } else if memo.headingUp != state.headingUp, let current = memo.center {
            // Not following: a switch between heading-up and north-up only turns the map where it is.
            center = current
        } else {
            memo.headingUp = state.headingUp
            return
        }
        memo.headingUp = state.headingUp
        let camera = MapCamera(centerCoordinate: center, distance: memo.distance, heading: cameraHeading, pitch: 0)
        if animated, memo.positioned {
            withAnimation(.linear(duration: Self.glideSeconds)) { position = .camera(camera) }
        } else {
            position = .camera(camera)
        }
        memo.positioned = true
    }
}

/// What the camera follows; a change moves it.
private struct LiveCameraTarget: Equatable {
    var latitude: Double?
    var longitude: Double?
    var heading: Double?
    var headingUp: Bool
    var following: Bool
}

/// Where the camera ended up. Changes do not redraw the map, so it is a plain object, not state.
private final class CameraMemo {
    var distance = LiveRouteMap.followDistance
    var center: CLLocationCoordinate2D?
    var headingUp = true
    var positioned = false
}

/// The athlete as a white disc with an orange arrow in the direction of travel, or a dot before there is
/// one. Map annotations stay upright, so the arrow turns by the heading relative to the camera.
private struct LiveLocationMarker: View {
    let heading: Float?
    let state: LiveMapState

    var body: some View {
        ZStack {
            Circle()
                .fill(Color.white)
                .frame(width: 30, height: 30)
                .shadow(color: Color.black.opacity(0.33), radius: 3, y: 1)
            if let heading {
                Image(systemName: "location.north.fill")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Palette.accent)
                    .rotationEffect(.degrees(Double(heading) - state.cameraHeading))
            } else {
                Circle()
                    .fill(Palette.accent)
                    .frame(width: 16, height: 16)
                    .overlay(Circle().stroke(Palette.onAccent, lineWidth: 1.5))
            }
        }
        .accessibilityHidden(true)
    }
}
