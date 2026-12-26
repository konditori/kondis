import CoreLocation
import Foundation
import KondisCore
import OSLog

/// Recording's log, usable from Core Location's callbacks as well as the main actor.
nonisolated enum RecordingLog {
    static let logger = Logger(subsystem: "org.kondis.app", category: "recording")
}

/// What the location permission allows. A route needs precise location, as the Android client requires
/// ACCESS_FINE_LOCATION; approximate location is off by hundreds of metres.
enum LocationAccess: Equatable {
    case notDetermined
    /// Denied, or restricted by device management or parental controls.
    case denied
    case reducedAccuracy
    case granted

    /// What [manager]'s app is allowed now.
    init(_ manager: CLLocationManager) {
        switch manager.authorizationStatus {
        case .notDetermined: self = .notDetermined
        case .restricted, .denied: self = .denied
        case .authorizedAlways, .authorizedWhenInUse:
            self = manager.accuracyAuthorization == .fullAccuracy ? .granted : .reducedAccuracy
        @unknown default: self = .denied
        }
    }
}

/// GPS fixes from Core Location, as the Android client's RecordingService listens to the GPS provider.
/// While recording it keeps running in the background, with the location indicator showing.
final class LocationRecorder {
    var onLocations: (([TrackPoint]) -> Void)?
    var onAuthorizationChange: (() -> Void)?

    private let manager = CLLocationManager()
    // CLLocationManager holds its delegate weakly, so this strong reference keeps it alive.
    private let delegate = LocationDelegate() // swiftlint:disable:this weak_delegate
    private var backgroundSession: CLBackgroundActivitySession?

    init() {
        delegate.owner = self
        manager.delegate = delegate
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.pausesLocationUpdatesAutomatically = false
    }

    var access: LocationAccess { LocationAccess(manager) }

    /// Asks for When In Use access. Recording runs in the foreground first and then keeps going in the
    /// background through a background activity session, which needs no Always access.
    func requestAuthorization() {
        manager.requestWhenInUseAuthorization()
    }

    /// Starts fixes for [sport]. [background] keeps them coming with the screen off, for a recording; the
    /// warm-up before the start stops when the app leaves the foreground.
    func start(sport: String, background: Bool) {
        manager.activityType = RecordSports.isVehicular(sport) ? .otherNavigation : .fitness
        // A recording gets a new fix for every metre moved, like the Android client's one-metre minimum distance.
        // The warm-up gets all: standing still, a fresh fix would otherwise not follow an old cached one.
        manager.distanceFilter = background ? 1 : kCLDistanceFilterNone
        if background {
            if backgroundSession == nil { backgroundSession = CLBackgroundActivitySession() }
            manager.allowsBackgroundLocationUpdates = true
            manager.showsBackgroundLocationIndicator = true
        } else if backgroundSession == nil {
            manager.allowsBackgroundLocationUpdates = false
        }
        manager.startUpdatingLocation()
    }

    /// Stops fixes; a paused recording keeps its background session so it can resume.
    func stop() {
        manager.stopUpdatingLocation()
    }

    /// Ends the recording's background session and stops fixes.
    func end() {
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        backgroundSession?.invalidate()
        backgroundSession = nil
    }

    /// Keeps the app eligible for background location while a restored recording is paused.
    func keepBackgroundSession() {
        if backgroundSession == nil { backgroundSession = CLBackgroundActivitySession() }
    }

    fileprivate func deliver(_ points: [TrackPoint]) { onLocations?(points) }
    fileprivate func authorizationChanged() { onAuthorizationChange?() }
}

/// Core Location calls its delegate on the thread that made the manager, but as a framework callback, so
/// the delegate is nonisolated and hops to the main actor with plain values.
private final nonisolated class LocationDelegate: NSObject, CLLocationManagerDelegate, @unchecked Sendable {
    weak var owner: LocationRecorder?

    func locationManager(_: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let points = locations.compactMap(Self.trackPoint)
        guard !points.isEmpty else { return }
        let owner = owner
        Task { @MainActor in owner?.deliver(points) }
    }

    func locationManagerDidChangeAuthorization(_: CLLocationManager) {
        let owner = owner
        Task { @MainActor in owner?.authorizationChanged() }
    }

    func locationManager(_: CLLocationManager, didFailWithError error: Error) {
        // A missing fix (kCLErrorLocationUnknown) is temporary and the manager keeps trying; a denial arrives
        // as an authorization change.
        if (error as? CLError)?.code == .locationUnknown { return }
        logFailure("Location updates failed", error, logger: RecordingLog.logger)
    }

    static func trackPoint(_ location: CLLocation) -> TrackPoint? {
        // A negative accuracy marks an invalid fix.
        guard location.horizontalAccuracy >= 0 else { return nil }
        let courseKnown = location.course >= 0 && location.courseAccuracy >= 0 &&
            location.speed >= TrackPoint.minBearingSpeed
        return TrackPoint(
            latitude: location.coordinate.latitude,
            longitude: location.coordinate.longitude,
            altitude: location.verticalAccuracy > 0 ? location.altitude : nil,
            recordedAt: location.timestamp,
            accuracyMeters: Float(location.horizontalAccuracy),
            bearingDegrees: courseKnown ? Float(location.course) : nil
        )
    }
}
