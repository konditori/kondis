import KondisCore
import MapKit
import SwiftUI
import UIKit

/// A still map of a route: an Apple Maps snapshot framing the track (and [currentLocation], a
/// [longitude, latitude] pair, when given) with the route drawn over it. It cannot be panned, so a feed of
/// cards scrolls freely; snapshots are kept in memory per route and size.
struct StaticRoutePreview: View {
    let track: Track
    var currentLocation: [Double]?

    @Environment(\.displayScale) private var displayScale
    @State private var image: UIImage?

    init(track: Track, currentLocation: [Double]? = nil) {
        self.track = track
        self.currentLocation = currentLocation
    }

    var body: some View {
        let geometry = RoutePreviewGeometry(track: track, currentLocation: currentLocation)
        GeometryReader { proxy in
            let request = SnapshotRequest(geometry: geometry, size: proxy.size, scale: displayScale)
            ZStack {
                Palette.surfaceMuted
                // The previous snapshot stays until the next is ready, so the map never blinks empty.
                if let image {
                    Image(uiImage: image).resizable()
                }
            }
            .task(id: request) {
                if let snapshot = await RouteSnapshots.image(for: request) { image = snapshot }
            }
        }
        .accessibilityElement()
        .accessibilityLabel(tr("activity_route_map"))
        .accessibilityAddTraits(.isImage)
    }
}

/// What to render: the route, at a size and screen scale.
nonisolated struct SnapshotRequest: Hashable, Sendable {
    let geometry: RoutePreviewGeometry
    let size: CGSize
    let scale: CGFloat

    var cacheKey: String {
        "\(geometry.cacheKey)|\(Int(size.width))x\(Int(size.height))@\(scale)"
    }

    static func == (lhs: SnapshotRequest, rhs: SnapshotRequest) -> Bool {
        lhs.cacheKey == rhs.cacheKey
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(cacheKey)
    }
}

/// The route's color as plain components, so the drawing can happen off the main thread.
private nonisolated struct RouteColor: Sendable {
    var red: CGFloat = 0
    var green: CGFloat = 0
    var blue: CGFloat = 0
    var alpha: CGFloat = 1

    var uiColor: UIColor { UIColor(red: red, green: green, blue: blue, alpha: alpha) }
}

enum RouteSnapshots {
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        // About 20 maps at a phone's width and scale; cost is counted in bytes.
        cache.totalCostLimit = 64 * 1024 * 1024
        return cache
    }()

    /// Map points per screen point at the closest zoom, as the Android renderer stops at zoom 18: a short route
    /// or a single position is not magnified into a blur.
    private static let closestMapPointsPerPoint = 4.0
    private static let padding: CGFloat = 24

    static func image(for request: SnapshotRequest) async -> UIImage? {
        let key = request.cacheKey as NSString
        if let cached = cache.object(forKey: key) { return cached }
        guard request.size.width >= 1, request.size.height >= 1, let rect = mapRect(for: request) else { return nil }

        let options = MKMapSnapshotter.Options()
        options.mapRect = rect
        options.size = request.size
        options.mapType = .standard
        options.pointOfInterestFilter = .excludingAll
        // Map tiles stay light in dark mode, as on the web, so the route keeps its light-mode color.
        // Without a display scale in the traits, the snapshot renders at the screen's scale.
        options.traitCollection = UITraitCollection(userInterfaceStyle: .light)

        var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 1)
        _ = UIColor(Palette.routeOnMap).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        let color = RouteColor(red: red, green: green, blue: blue, alpha: alpha)
        let route = request.geometry.route
        let current = request.geometry.currentLocation

        let snapshotter = MKMapSnapshotter(options: options)
        let image: UIImage? = await withCheckedContinuation { continuation in
            // MapKit calls back on this queue; the handler touches nothing but its arguments.
            snapshotter.start(with: DispatchQueue.global(qos: .userInitiated)) { @Sendable snapshot, error in
                guard let snapshot else {
                    if let error { logFailure("Could not render a route map", error) }
                    continuation.resume(returning: nil)
                    return
                }
                continuation.resume(returning: draw(snapshot, route: route, current: current, color: color))
            }
        }
        withExtendedLifetime(snapshotter) {}
        if let image {
            let pixels = image.size.width * image.scale * image.size.height * image.scale
            cache.setObject(image, forKey: key, cost: Int(pixels) * 4)
        }
        return image
    }

    /// The map area that frames the route with [padding] around it, in the view's aspect ratio.
    private static func mapRect(for request: SnapshotRequest) -> MKMapRect? {
        guard let bounds = request.geometry.bounds else { return nil }
        let corner1 = MKMapPoint(CLLocationCoordinate2D(latitude: bounds.maxLatitude, longitude: bounds.minLongitude))
        let corner2 = MKMapPoint(CLLocationCoordinate2D(latitude: bounds.minLatitude, longitude: bounds.maxLongitude))
        let routeRect = MKMapRect(
            x: min(corner1.x, corner2.x),
            y: min(corner1.y, corner2.y),
            width: abs(corner2.x - corner1.x),
            height: abs(corner2.y - corner1.y)
        )
        let usableWidth = max(Double(request.size.width - padding * 2), 1)
        let usableHeight = max(Double(request.size.height - padding * 2), 1)
        let perPoint = max(routeRect.width / usableWidth, routeRect.height / usableHeight, closestMapPointsPerPoint)
        let width = Double(request.size.width) * perPoint
        let height = Double(request.size.height) * perPoint
        return MKMapRect(x: routeRect.midX - width / 2, y: routeRect.midY - height / 2, width: width, height: height)
    }

    /// The snapshot with the route over it: a white casing under a line in the route color, and the current
    /// position as a dot.
    private nonisolated static func draw(
        _ snapshot: MKMapSnapshotter.Snapshot,
        route: [RoutePreviewPoint],
        current: RoutePreviewPoint?,
        color: RouteColor
    ) -> UIImage {
        let base = snapshot.image
        let format = UIGraphicsImageRendererFormat()
        format.scale = base.scale
        format.opaque = true
        return UIGraphicsImageRenderer(size: base.size, format: format).image { _ in
            base.draw(at: .zero)
            if route.count > 1 {
                let path = UIBezierPath()
                for (index, point) in route.enumerated() {
                    let location = snapshot.point(for: CLLocationCoordinate2D(latitude: point.latitude, longitude: point.longitude))
                    if index == 0 { path.move(to: location) } else { path.addLine(to: location) }
                }
                path.lineCapStyle = .round
                path.lineJoinStyle = .round
                UIColor.white.setStroke()
                path.lineWidth = 7
                path.stroke()
                color.uiColor.setStroke()
                path.lineWidth = 4
                path.stroke()
            }
            if let current {
                let center = snapshot.point(for: CLLocationCoordinate2D(latitude: current.latitude, longitude: current.longitude))
                UIColor.white.setFill()
                UIBezierPath(arcCenter: center, radius: 10, startAngle: 0, endAngle: .pi * 2, clockwise: true).fill()
                color.uiColor.setFill()
                UIBezierPath(arcCenter: center, radius: 7, startAngle: 0, endAngle: .pi * 2, clockwise: true).fill()
            }
        }
    }
}
