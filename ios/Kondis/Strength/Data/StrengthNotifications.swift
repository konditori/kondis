import Foundation
import KondisCore
import UserNotifications

/// The strength workout's local notifications, following the cached workout as the Android client's
/// StrengthNotifications does: "Rest is over" when a rest ends, a quiet "Rest time" notice with +30 s and Stop
/// rest while one runs, and "Are you still working out?" once a workout has gone half an hour without a change.
/// Android's exact alarms become notifications iOS delivers at their time, rescheduled on every change, so they
/// arrive while the app is suspended.
final class StrengthNotifications {
    static let shared = StrengthNotifications()

    nonisolated static let ADD_REST = "app.kondis.strength.ADD_REST"
    nonisolated static let SKIP_REST = "app.kondis.strength.SKIP_REST"

    /// The running rest, with its actions. Shown quietly, in the list only, like Android's ongoing notification.
    nonisolated static let restCategory = "app.kondis.strength.rest"
    nonisolated static let restOverCategory = "app.kondis.strength.rest-over"
    nonisolated static let idleCategory = "app.kondis.strength.idle"

    private static let restingId = "strength-resting"
    private static let restOverId = "strength-rest-over"
    private static let idleId = "strength-idle"
    private static let idleKey = "strength_idle"

    private let center: UNUserNotificationCenter
    private let defaults: UserDefaults
    private var authorizationRequested = false

    init(center: UNUserNotificationCenter = .current(), defaults: UserDefaults = .standard) {
        self.center = center
        self.defaults = defaults
    }

    /// The categories and their actions, registered at launch.
    static func categories() -> Set<UNNotificationCategory> {
        let more = UNNotificationAction(identifier: ADD_REST, title: tr("strength_rest_more"), options: [])
        let stop = UNNotificationAction(identifier: SKIP_REST, title: tr("strength_rest_stop"), options: [])
        return [
            UNNotificationCategory(identifier: restCategory, actions: [more, stop], intentIdentifiers: []),
            UNNotificationCategory(identifier: restOverCategory, actions: [], intentIdentifiers: []),
            UNNotificationCategory(identifier: idleCategory, actions: [], intentIdentifiers: []),
        ]
    }

    /// Brings the notifications in line with `workout`, the cached active workout, or takes them all away when
    /// there is none.
    func update(_ workout: StrengthWorkout?) {
        guard let workout else {
            cancel()
            return
        }
        requestAuthorization()
        let now = Date()
        scheduleIdleReminder(workout, now: now)

        center.removePendingNotificationRequests(withIdentifiers: [Self.restOverId])
        let end = workout.restEndsAt.flatMap(KondisDate.parse).flatMap { $0 > now ? $0 : nil }
        guard let end, workout.pausedAt == nil, let restEndsAt = workout.restEndsAt else {
            center.removeDeliveredNotifications(withIdentifiers: [Self.restingId])
            return
        }
        let info = ["id": workout.id, "end": restEndsAt]
        center.removeDeliveredNotifications(withIdentifiers: [Self.restOverId])

        let over = UNMutableNotificationContent()
        over.title = tr("strength_rest_over")
        over.body = workout.name
        over.sound = .default
        over.categoryIdentifier = Self.restOverCategory
        over.userInfo = info
        add(Self.restOverId, over, at: end, now: now)

        let resting = UNMutableNotificationContent()
        resting.title = workout.name
        resting.body = tr("strength_rest_edit")
        resting.categoryIdentifier = Self.restCategory
        resting.userInfo = info
        resting.interruptionLevel = .passive
        add(Self.restingId, resting, at: nil, now: now)
    }

    /// Takes every strength notification away and forgets the idle clock: the workout is over.
    func cancel() {
        let ids = [Self.restingId, Self.restOverId, Self.idleId]
        center.removePendingNotificationRequests(withIdentifiers: ids)
        center.removeDeliveredNotifications(withIdentifiers: ids)
        defaults.removeObject(forKey: Self.idleKey)
    }

    /// Schedules "Are you still working out?" for half an hour after the workout last changed. Asked once per
    /// quiet spell; a change takes a question already shown away and starts the clock again.
    private func scheduleIdleReminder(_ workout: StrengthWorkout, now: Date) {
        switch StrengthIdleReminder.plan(workout, seen: idleState(), now: now) {
        case .cancel:
            return
        case let .schedule(state, due, changed):
            if changed {
                saveIdleState(state)
                center.removeDeliveredNotifications(withIdentifiers: [Self.idleId])
            }
            center.removePendingNotificationRequests(withIdentifiers: [Self.idleId])
            guard due > now else { return }
            let content = UNMutableNotificationContent()
            content.title = tr("strength_idle_title")
            content.body = tr("strength_idle_text", workout.name)
            content.sound = .default
            content.categoryIdentifier = Self.idleCategory
            content.userInfo = ["id": workout.id]
            add(Self.idleId, content, at: due, now: now)
        }
    }

    private func idleState() -> StrengthIdleState? {
        defaults.data(forKey: Self.idleKey).flatMap { try? JSONDecoder().decode(StrengthIdleState.self, from: $0) }
    }

    private func saveIdleState(_ state: StrengthIdleState) {
        guard let data = try? JSONEncoder().encode(state) else { return }
        defaults.set(data, forKey: Self.idleKey)
    }

    /// Posts `content` now, or at `date`.
    private func add(_ id: String, _ content: UNMutableNotificationContent, at date: Date?, now: Date) {
        let trigger = date.map {
            UNTimeIntervalNotificationTrigger(timeInterval: max($0.timeIntervalSince(now), 1), repeats: false)
        }
        let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
        center.add(request) { @Sendable error in
            if let error { logFailure("Could not schedule a strength notification", error) }
        }
    }

    /// Asks once per launch, when a workout first runs: the rest and idle notifications are what it is for.
    private func requestAuthorization() {
        guard !authorizationRequested else { return }
        authorizationRequested = true
        center.requestAuthorization(options: [.alert, .sound]) { @Sendable _, error in
            if let error { logFailure("Could not ask to post notifications", error) }
        }
    }
}

extension Notification.Name {
    /// A strength notification was tapped: the record tab should open the workout.
    static let strengthNotificationOpened = Notification.Name("org.kondis.app.strengthNotificationOpened")
}

/// Launch-time setup of strength training: the notification categories and the app's one notification
/// delegate, which shows notifications while the app is open and routes their actions to the workout.
enum StrengthLifecycle {
    static func register() {
        let center = UNUserNotificationCenter.current()
        center.setNotificationCategories(StrengthNotifications.categories())
        center.delegate = StrengthNotificationDelegate.shared
    }
}

/// UNUserNotificationCenter calls its delegate on a queue of its own, so this is nonisolated and hops to the
/// main actor for the work.
final nonisolated class StrengthNotificationDelegate: NSObject, UNUserNotificationCenterDelegate, Sendable {
    static let shared = StrengthNotificationDelegate()

    func userNotificationCenter(
        _: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        // The running rest is on screen already; the rest stays quiet in the list, everything else shows.
        if notification.request.content.categoryIdentifier == StrengthNotifications.restCategory {
            completionHandler([.list])
        } else {
            completionHandler([.banner, .list, .sound])
        }
    }

    func userNotificationCenter(
        _: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let action = response.actionIdentifier
        let content = response.notification.request.content
        let category = content.categoryIdentifier
        let id = content.userInfo["id"] as? String
        let end = content.userInfo["end"] as? String
        nonisolated(unsafe) let done = completionHandler
        Task { @MainActor in
            switch action {
            case StrengthNotifications.ADD_REST, StrengthNotifications.SKIP_REST:
                if let id, let end {
                    await StrengthRepository.shared.handleRestNotification(id: id, end: end, action: action)
                }
            case UNNotificationDefaultActionIdentifier:
                if [
                    StrengthNotifications.restCategory,
                    StrengthNotifications.restOverCategory,
                    StrengthNotifications.idleCategory
                ].contains(category) {
                    NotificationCenter.default.post(name: .strengthNotificationOpened, object: nil)
                }
            default:
                break
            }
            done()
        }
    }
}
