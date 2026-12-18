import KondisCore
import Observation
import SwiftUI

/// A screen pushed onto a tab's stack.
enum Route: Hashable {
    case activity(id: String)
    case discussion(activityId: String)
    case matchedRoutes(activityId: String)
    case bestEfforts(sport: String, type: String)
    case people
    case profile(userId: String)
    case settings
    case jobQueues
    case takeoutImport(TakeoutSource)
    case liveStrength(workoutId: String)
}

enum AppTab: String, Hashable, CaseIterable {
    case home, record, you

    var labelKey: String {
        switch self {
        case .home: "home"
        case .record: "record"
        case .you: "you"
        }
    }

    var systemImage: String {
        switch self {
        case .home: "chart.xyaxis.line"
        case .record: "record.circle"
        case .you: "person"
        }
    }
}

/// The selected tab and each tab's stack. Screens push with `NavigationLink(value: Route…)` or through this.
///
/// On an iPad's regular width Home shows the feed beside what it opened, and Home's stack is the right
/// column's; the feed column itself never pushes. Either way the stack is the same, so rotating or resizing
/// the window keeps what is open.
@Observable
final class Navigator {
    var tab: AppTab = .home
    var paths: [AppTab: [Route]] = [:]

    func path(for tab: AppTab) -> Binding<[Route]> {
        Binding(get: { self.paths[tab] ?? [] }, set: { self.paths[tab] = $0 })
    }

    /// Pushes [route] on the current tab. From the feed column of a split Home, [replacingDetail] makes it
    /// replace what the feed opened before rather than stack on it.
    func push(_ route: Route, replacingDetail: Bool = false) {
        if replacingDetail {
            paths[tab] = [route]
        } else {
            paths[tab, default: []].append(route)
        }
    }

    /// The feed column's stack in a split Home. A link there opens its screen in the right column, in place
    /// of what was open, and the feed column stays at the feed.
    var feedColumnPath: Binding<[Route]> {
        Binding(get: { [] }, set: { routes in
            if !routes.isEmpty { self.paths[.home] = routes }
        })
    }

    func pop() {
        if paths[tab]?.isEmpty == false { paths[tab]?.removeLast() }
    }

    /// Shows [tab] with exactly [path] on its stack.
    func show(_ tab: AppTab, path: [Route] = []) {
        self.tab = tab
        paths[tab] = path
    }

    /// Opens someone's profile, or the You tab for the signed-in account.
    func openProfile(_ userId: String, accountId: String?) {
        if userId == accountId { show(.you) } else { push(.profile(userId: userId)) }
    }
}

extension EnvironmentValues {
    /// Whether a view sits in the feed column of a split Home, where what it opens replaces the right column.
    @Entry var inFeedColumn = false
}

/// The screen for each [Route]. Every tab's stack uses it.
struct RouteDestination: View {
    let route: Route

    var body: some View {
        screen.readableWidth()
    }

    @ViewBuilder
    private var screen: some View {
        switch route {
        case let .activity(id): ActivityDetailView(id: id)
        case let .discussion(activityId): ActivityDiscussionView(id: activityId)
        case let .matchedRoutes(activityId): MatchedRoutesView(id: activityId)
        case let .bestEfforts(sport, type): BestEffortsView(sport: sport, type: type)
        case .people: PeopleView()
        case let .profile(userId): ProfileView(userId: userId)
        case .settings: SettingsView()
        case .jobQueues: JobQueuesView()
        case let .takeoutImport(source): TakeoutImportView(source: source)
        case let .liveStrength(workoutId): LiveStrengthView(id: workoutId)
        }
    }
}
