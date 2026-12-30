/// Runs a sync one round at a time. A call during a round means that something changed, such as the network that
/// came back while the round still waits for the old one, so another round may follow.
public actor SyncRounds {
    private var running = false
    private var again = false

    public init() {}

    /// Runs [round]. During another call's round it does nothing but ask that call for one more. However many ask,
    /// one round follows, and only if [isNeeded] then says so. None follows once the running call was cancelled.
    public func run(_ round: @Sendable () async -> Void, isNeeded: @Sendable () async -> Bool) async {
        guard !running else {
            again = true
            return
        }
        running = true
        again = false
        await round()
        while again, !Task.isCancelled {
            again = false
            if await isNeeded() { await round() }
        }
        running = false
    }
}
