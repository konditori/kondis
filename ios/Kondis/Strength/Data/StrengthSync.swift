import Foundation
import KondisCore

/// Sends the strength edits saved offline (the Android client's StrengthSyncWorker). BackgroundSync calls it
/// when the app becomes active, when the network comes back and from its background task; the repository
/// calls it after every edit. A call while a sync runs makes that sync go round once more, so an edit queued
/// during it is not left behind.
enum StrengthSync {
    private static var running = false
    private static var again = false

    static func syncPending() async {
        guard !running else {
            again = true
            return
        }
        running = true
        defer { running = false }
        repeat {
            again = false
            do {
                try await StrengthRepository.shared.syncPending()
            } catch {
                guard !isCancellation(error) else { return }
                logFailure("Could not sync the strength workout", error)
                // A connection failure, a server error or a rate limit is worth another try once iOS sees a
                // network; another client error would only fail again, and the edits wait for the next sync.
                if let http = error as? HTTPError, (400 ..< 500).contains(http.status), http.status != 429 {
                    return
                }
                BackgroundSync.schedule()
                return
            }
        } while again
    }
}
