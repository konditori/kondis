import BackgroundTasks
import Foundation
import KondisCore
import Network
import os

/// Sends work that was saved while offline: finished recordings and strength workouts. It runs when the app
/// becomes active with something to send, when the network comes back, and as a background task that iOS
/// schedules when there is connectivity (the Android client uses WorkManager for this).
enum BackgroundSync {
    nonisolated static let taskIdentifier = "org.kondis.app.sync"
    private static let monitor = NWPathMonitor()
    private static let rounds = SyncRounds()

    /// Registers the background task; call before launch finishes.
    static func register() {
        // iOS calls these handlers on its own queues, so they must not inherit the main actor.
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: nil) { @Sendable task in
            nonisolated(unsafe) let task = task
            schedule()
            // iOS wants to hear once that the task is over: when the work ends, or at once when its time runs out.
            let completed = OSAllocatedUnfairLock(initialState: false)
            let complete: @Sendable (Bool) -> Void = { success in
                let isFirst = completed.withLock { done in
                    defer { done = true }
                    return !done
                }
                if isFirst { task.setTaskCompleted(success: success) }
            }
            let work = Task { @MainActor in
                await syncNow()
                complete(true)
            }
            task.expirationHandler = {
                work.cancel()
                complete(false)
            }
        }
        monitor.pathUpdateHandler = { @Sendable path in
            guard path.status == .satisfied else { return }
            Task { await ReconnectWaits.shared.retryNow() }
            Task { @MainActor in await syncNow() }
        }
        monitor.start(queue: DispatchQueue(label: "org.kondis.app.network"))
    }

    /// Asks iOS to run the sync task once there is a network connection.
    nonisolated static func schedule() {
        let request = BGProcessingTaskRequest(identifier: taskIdentifier)
        request.requiresNetworkConnectivity = true
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            logFailure("Could not schedule background sync", error)
        }
    }

    /// The network may have been there all along, with only the server away: then nothing but opening the app
    /// tells that it is worth another try.
    static func appBecameActive() async {
        if await RecordingManager.shared.hasUnsent() {
            await syncNow()
        } else if await StrengthRepository.shared.hasUnsent() {
            await StrengthSync.syncPending()
        }
    }

    /// Sends everything pending now. A call while a sync runs makes it go round once more if anything is still
    /// unsent: it may be waiting for an answer over the network that was there before.
    static func syncNow() async {
        guard AppModel.shared.isSignedIn else { return }
        await rounds.run {
            await RecordingManager.shared.syncQueued()
            await StrengthSync.syncPending()
        } isNeeded: {
            await hasUnsent()
        }
    }

    private static func hasUnsent() async -> Bool {
        guard AppModel.shared.isSignedIn else { return false }
        if await RecordingManager.shared.hasUnsent() { return true }
        return await StrengthRepository.shared.hasUnsent()
    }
}
