import KondisCore
import SwiftUI

@main
struct KondisApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var app = AppModel.shared
    @State private var navigator = Navigator()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                .environment(navigator)
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.text)
                .tint(Palette.accentText)
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { Task { await BackgroundSync.appBecameActive() } }
                }
        }
    }
}

/// App-lifecycle hooks that SwiftUI has no scene API for: background tasks and notification actions.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _: UIApplication,
        didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-kondis-reset") {
                SettingsStore.shared.resetForTesting()
                AppModel.shared.reload()
            }
            let waiting = UserDefaults.standard.integer(forKey: "kondis-queue-recordings")
            if waiting > 0 { Task { await RecordingManager.shared.queueForTesting(waiting) } }
        #endif
        // Before the first scene appears: background task handlers and notification categories must be there by then.
        BackgroundSync.register()
        StrengthLifecycle.register()
        return true
    }
}
