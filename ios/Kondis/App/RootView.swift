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
        // A gateway session that has expired needs the browser sign-in again; probing the server moves the sign-in
        // screen to that step, as the Android client does when the flag turns true. This is the one place that does
        // it, since each probe opens the browser.
        .onChange(of: app.reauthorizationRequired, initial: true) { _, required in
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
    @Environment(\.horizontalSizeClass) private var sizeClass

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
                tabContent(tab)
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
    private func tabContent(_ tab: AppTab) -> some View {
        if tab == .home, sizeClass == .regular {
            HomeSplit()
        } else {
            NavigationStack(path: navigator.path(for: tab)) {
                rootScreen(tab)
                    .navigationDestination(for: Route.self) { RouteDestination(route: $0) }
            }
        }
    }

    @ViewBuilder
    private func rootScreen(_ tab: AppTab) -> some View {
        switch tab {
        case .home: FeedView().readableWidth()
        // Recording fills the screen with its map.
        case .record: RecordHub()
        case .you: ProfileView(userId: nil).readableWidth()
        }
    }
}

/// Home on an iPad's regular width: the feed in a column on the left and what it opened on the right, as
/// Mail does. The right column keeps Home's stack, so going back there returns to the placeholder.
private struct HomeSplit: View {
    @Environment(Navigator.self) private var navigator

    var body: some View {
        HStack(spacing: 0) {
            NavigationStack(path: navigator.feedColumnPath) {
                FeedView()
                    .navigationDestination(for: Route.self) { RouteDestination(route: $0) }
            }
            .environment(\.inFeedColumn, true)
            .frame(width: 400)
            Rectangle()
                .fill(Palette.border)
                .frame(width: 1)
                .ignoresSafeArea()
            NavigationStack(path: navigator.path(for: .home)) {
                NothingSelected()
                    .navigationDestination(for: Route.self) { RouteDestination(route: $0) }
            }
        }
    }
}

/// The right column of a split Home before an activity is chosen.
private struct NothingSelected: View {
    var body: some View {
        VStack(spacing: 12) {
            Text(verbatim: kondisLogo).font(.system(size: 36))
                .accessibilityHidden(true)
            Text(tr("no_activity_selected"))
                .font(KondisFont.titleLarge)
                .foregroundStyle(Palette.text)
            Text(tr("choose_activity_to_show"))
                .font(KondisFont.bodyLarge)
                .foregroundStyle(Palette.textMuted)
        }
        .multilineTextAlignment(.center)
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.page.ignoresSafeArea())
        .accessibilityIdentifier("nothing-selected")
    }
}

extension View {
    /// Keeps a screen at a readable width in the middle of a wide window, with the page colour either side. On a
    /// phone it changes nothing, so the view keeps its identity as the window resizes.
    func readableWidth() -> some View {
        frame(maxWidth: 720)
            .frame(maxWidth: .infinity)
            .background(Palette.page.ignoresSafeArea())
    }
}
