import Foundation

/// How long ago the server answered with the feed, or with the log of the You tab. Nothing tells the app of activities
/// that come while it is in the background, so what is not new any more is loaded again: the feed when its start is on
/// the screen, the log when its page is.
public struct FeedAge: Sendable {
    /// How long the feed counts as new, as in the Android client.
    private let fresh: Duration

    /// By the clock that also counts while the phone sleeps.
    private var loaded: ContinuousClock.Instant?

    public init(fresh: Duration = .seconds(60)) {
        self.fresh = fresh
    }

    /// The server answered.
    public mutating func loaded(at now: ContinuousClock.Instant = .now) {
        loaded = now
    }

    /// Something is known to be missing: what was loaded is old from now on.
    public mutating func expire(at now: ContinuousClock.Instant = .now) {
        if loaded != nil { loaded = now - fresh }
    }

    /// Whether to load the feed again. One that was never loaded is still on its way, unless that has [failed].
    public func isOld(failed: Bool, at now: ContinuousClock.Instant = .now) -> Bool {
        failed || loaded.map { now - $0 >= fresh } == true
    }
}
