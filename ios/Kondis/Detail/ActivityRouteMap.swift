import KondisCore
import MapKit
import SwiftUI

/// The route on an Apple map, framed to fit it. In the header it holds still (a tap opens it full screen);
/// full screen it pans and zooms.
struct ActivityRouteMap: View {
    let track: Track
    var interactive = false

    var body: some View {
        let points = RouteGeometry.simplified(RouteGeometry.points(track))
        let coordinates = points.map { CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude) }
        Map(initialPosition: Self.position(fitting: points), interactionModes: interactive ? .all : []) {
            MapPolyline(coordinates: coordinates)
                .stroke(Palette.routeOnMap, style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round))
        }
        .mapStyle(.standard(elevation: .flat, pointsOfInterest: .excludingAll))
        // Palette.routeOnMap is drawn for light map tiles, as on the web and Android, so the map stays light
        // in dark mode instead of losing the route against dark streets.
        .environment(\.colorScheme, .light)
    }

    static func position(fitting points: [GeoPoint]) -> MapCameraPosition {
        guard let region = RouteGeometry.region(fitting: points) else { return .automatic }
        return .region(MKCoordinateRegion(
            center: CLLocationCoordinate2D(latitude: region.center.latitude, longitude: region.center.longitude),
            span: MKCoordinateSpan(latitudeDelta: region.latitudeDelta, longitudeDelta: region.longitudeDelta)
        ))
    }
}

/// Where an activity without a route was done, such as a strength workout, as a pin on an Apple map. In the
/// header it holds still (a tap opens it full screen); full screen it pans and zooms.
struct ActivityPlaceMap: View {
    let place: GeoPoint
    var interactive = false

    var body: some View {
        let coordinate = CLLocationCoordinate2D(latitude: place.latitude, longitude: place.longitude)
        // About a kilometre across: the streets around the gym, not the whole town.
        let region = MKCoordinateRegion(center: coordinate, latitudinalMeters: 1000, longitudinalMeters: 1000)
        Map(initialPosition: .region(region), interactionModes: interactive ? .all : []) {
            Marker(tr("activity_location_map"), coordinate: coordinate)
                .tint(Palette.routeOnMap)
                .annotationTitles(.hidden)
        }
        .mapStyle(.standard(elevation: .flat, pointsOfInterest: .excludingAll))
        // Light like the route map, whose colours this pin shares.
        .environment(\.colorScheme, .light)
    }
}

/// The route, or the place of an activity without one, full screen to pan and zoom, with a way back to the
/// activity.
struct ActivityMapViewer: View {
    private let track: Track?
    private let place: GeoPoint?
    private let loadRecorded: () async -> Track?
    /// The track with every point, which replaces [track] once it is there.
    @State private var recorded: Track?
    @Environment(\.dismiss) private var dismiss

    init(track: Track, loadRecorded: @escaping () async -> Track?) {
        self.track = track
        self.loadRecorded = loadRecorded
        place = nil
    }

    init(place: GeoPoint) {
        track = nil
        loadRecorded = { nil }
        self.place = place
    }

    var body: some View {
        map
            .ignoresSafeArea()
            .overlay(alignment: .topLeading) {
                Button { dismiss() } label: {
                    Image(systemName: "chevron.backward")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 44, height: 44)
                        .background(Circle().fill(Color.black.opacity(0.75)))
                }
                .accessibilityLabel(tr("back_to_activity"))
                .accessibilityIdentifier("map-viewer-close")
                .padding(12)
            }
            .task { recorded = await loadRecorded() }
    }

    @ViewBuilder
    private var map: some View {
        if let place {
            ActivityPlaceMap(place: place, interactive: true)
        } else if let track {
            ActivityRouteMap(track: recorded ?? track, interactive: true)
        }
    }
}
