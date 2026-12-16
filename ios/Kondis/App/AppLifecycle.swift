import Foundation

/// Work every feature registers at launch, before the first scene appears: background task handlers and
/// notification categories must be registered then.
enum AppLifecycle {
    static func didFinishLaunching() {
        BackgroundSync.register()
        StrengthLifecycle.register()
    }
}
