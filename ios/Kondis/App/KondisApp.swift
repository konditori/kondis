import KondisCore
import SwiftUI

@main
struct KondisApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var app = AppModel.shared
    @State private var navigator = Navigator()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                .environment(navigator)
                .font(KondisFont.bodyMedium)
                .foregroundStyle(Palette.text)
                .tint(Palette.accentText)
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
        #endif
        AppLifecycle.didFinishLaunching()
        return true
    }
}
