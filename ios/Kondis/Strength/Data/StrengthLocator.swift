import CoreLocation
import Foundation
import KondisCore

/// Where a strength workout is done: one Core Location fix, as the Android client takes one for a workout.
/// A workout needs no route, so it asks only for When In Use access and never runs in the background.
final class StrengthLocator {
    static let shared = StrengthLocator()

    private let manager = CLLocationManager()
    // CLLocationManager holds its delegate weakly, so this strong reference keeps it alive.
    private let delegate = StrengthLocatorDelegate() // swiftlint:disable:this weak_delegate
    private var waiting: [CheckedContinuation<GeoPoint?, Never>] = []
    /// Whether this launch asked for access, so a workout waits for the answer instead of going without.
    private(set) var askedForAccess = false

    private init() {
        delegate.owner = self
        manager.delegate = delegate
        // A gym is found to within a hundred metres; a finer fix takes longer, and indoors may not come at all.
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    var access: LocationAccess { LocationAccess(manager) }

    /// Asks for When In Use access when it was never asked; does nothing once the lifter has answered.
    func requestAccessIfNeeded() {
        guard manager.authorizationStatus == .notDetermined else { return }
        askedForAccess = true
        manager.requestWhenInUseAuthorization()
    }

    /// One fix, or nil when Core Location gives up (no access, or no fix before its timeout). Callers waiting
    /// together share the one request.
    func position() async -> GeoPoint? {
        await withCheckedContinuation { continuation in
            waiting.append(continuation)
            if waiting.count == 1 { manager.requestLocation() }
        }
    }

    fileprivate func deliver(_ position: GeoPoint?) {
        let current = waiting
        waiting = []
        for continuation in current {
            continuation.resume(returning: position)
        }
    }
}

/// Core Location calls its delegate as a framework callback, so the delegate is nonisolated and hops to the
/// main actor with plain values, as LocationRecorder's does.
private final nonisolated class StrengthLocatorDelegate: NSObject, CLLocationManagerDelegate, @unchecked Sendable {
    weak var owner: StrengthLocator?

    func locationManager(_: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        // A negative accuracy marks an invalid fix.
        let position = locations.last { $0.horizontalAccuracy >= 0 }.map {
            GeoPoint(latitude: $0.coordinate.latitude, longitude: $0.coordinate.longitude)
        }
        let owner = owner
        Task { @MainActor in owner?.deliver(position) }
    }

    func locationManager(_: CLLocationManager, didFailWithError error: Error) {
        // A request that finds no fix in time ends here, as does one without access; the workout goes without
        // a place for now and tries again later.
        if (error as? CLError)?.code != .locationUnknown {
            logFailure("Could not find where the workout is done", error)
        }
        let owner = owner
        Task { @MainActor in owner?.deliver(nil) }
    }
}
