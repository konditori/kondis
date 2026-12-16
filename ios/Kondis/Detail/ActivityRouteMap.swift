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

/// The route full screen, to pan and zoom, with a way back to the activity.
struct ActivityMapViewer: View {
    let track: Track
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ActivityRouteMap(track: track, interactive: true)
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
    }
}
