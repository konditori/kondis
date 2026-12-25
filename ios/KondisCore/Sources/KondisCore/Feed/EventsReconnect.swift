import Foundation

/// How long to wait before opening the events socket again: about a second at first, then doubling to half a
/// minute while connections keep failing, as the Android client does.
public struct ReconnectBackoff: Sendable {
    /// A connection that held this long was a working one.
    static let stableAfter: Duration = .seconds(10)

    private var failures = 0
    private var opened: ContinuousClock.Instant?

    public init() {}

    /// The socket is open.
    public mutating func connected(at now: ContinuousClock.Instant = .now) {
        opened = now
    }

    /// The connection closed, or could not be opened. Returns the wait before the next attempt.
    public mutating func closed(at now: ContinuousClock.Instant = .now) -> Duration {
        if let opened, now - opened >= Self.stableAfter { failures = 0 }
        opened = nil
        defer { failures += 1 }
        return Self.delay(failures: failures)
    }

    /// The wait after [failures] failed connections in a row. The [jitter] keeps the phones of a server that
    /// restarts from all coming back at the same moment.
    static func delay(failures: Int, jitter: Double = .random(in: 0.5 ... 1)) -> Duration {
        .seconds(min(1 << min(max(failures, 0), 5), 30)) * jitter
    }
}

/// The waits between attempts to connect, which end early when the network is back.
public actor ReconnectWaits {
    public static let shared = ReconnectWaits()

    private var waits: [UUID: Task<Void, Never>] = [:]

    init() {}

    var waiting: Int { waits.count }

    /// Returns after [delay], or sooner after `retryNow` or when the calling task is cancelled. Time counts while
    /// iOS has the app suspended too.
    public func wait(for delay: Duration) async {
        let id = UUID()
        let wait = Task { _ = try? await Task.sleep(for: delay, clock: .continuous) }
        waits[id] = wait
        await withTaskCancellationHandler {
            await wait.value
        } onCancel: {
            wait.cancel()
        }
        waits[id] = nil
    }

    /// Ends every wait there is now.
    public func retryNow() {
        for wait in waits.values {
            wait.cancel()
        }
    }
}
