import Combine
import KondisCore
import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator

    var body: some View {
        Group {
            if !app.isSignedIn || app.reauthorizationRequired {
                LoginView()
            } else {
                MainTabs()
            }
        }
        .background(Palette.page.ignoresSafeArea())
        .task { await app.start() }
        // A gateway session that expires mid-session needs the browser sign-in again; probing the server
        // moves the sign-in screen to that step, as the Android client does when the flag turns true.
        .onChange(of: app.reauthorizationRequired) { _, required in
            if required { Task { await app.checkServer(app.settings.serverUrl) } }
        }
        // Tapping a strength notification (rest over, still working out?) opens the workout, which the record
        // tab shows while one is active.
        .onReceive(NotificationCenter.default.publisher(for: .strengthNotificationOpened)) { _ in
            navigator.show(.record)
        }
    }
}

private struct MainTabs: View {
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator

    var body: some View {
        @Bindable var navigator = navigator
        let recordingActive = app.recording.isActive
        TabView(selection: Binding(
            get: { navigator.tab },
            set: { tab in
                if tab == .record, navigator.tab != .record { app.recording.prepareRecordScreen() }
                navigator.tab = tab
            }
        )) {
            ForEach(AppTab.allCases, id: \.self) { tab in
                NavigationStack(path: navigator.path(for: tab)) {
                    rootScreen(tab)
                        .navigationDestination(for: Route.self) { RouteDestination(route: $0) }
                }
                .tabItem { Label(tr(tab.labelKey), systemImage: tab.systemImage) }
                .tag(tab)
                .accessibilityIdentifier("tab-\(tab.rawValue)")
                // While recording, the record screen is the only screen.
                .toolbar(recordingActive ? .hidden : .automatic, for: .tabBar)
            }
        }
        .tint(Palette.accentText)
        .onChange(of: recordingActive, initial: true) { _, active in
            if active { navigator.show(.record) }
        }
    }

    @ViewBuilder
    private func rootScreen(_ tab: AppTab) -> some View {
        switch tab {
        case .home: FeedView()
        case .record: RecordHub()
        case .you: ProfileView(userId: nil)
        }
    }
}
