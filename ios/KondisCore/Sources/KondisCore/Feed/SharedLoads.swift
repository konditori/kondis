/// Loads that several views may wait for, by key. However many ask for a key at the same time, it loads once.
///
/// A load that every view has left goes on, as the view often comes back. When another load starts, only the last
/// few that were left still go on and the others are stopped, so what is on screen does not share the connection with
/// everything that was scrolled past.
@MainActor
public final class SharedLoads<Value: Sendable> {
    struct Load {
        let id: Int
        let task: Task<Value?, Never>
        var waiting = 0
        /// When the last view left, counted in views that left.
        var left = 0
    }

    /// As many as the photos an activity's card shows, so scrolling back to the card before finds them all.
    private let kept = 3

    private(set) var loads: [String: Load] = [:]
    private var lastId = 0
    private var departures = 0

    public init() {}

    /// What [load] returns, or what the load already running for [key] does. A caller counts as waiting until its
    /// own task is cancelled, and gets nil from then on: its view may show something else by now. When [load] is
    /// stopped, its task is cancelled.
    public func value(for key: String, load: @escaping @MainActor () async -> Value?) async -> Value? {
        let running = loads[key] ?? start(key, load)
        let id = running.id
        loads[key]?.waiting += 1
        return await withTaskCancellationHandler {
            let value = await running.task.value
            return Task.isCancelled ? nil : value
        } onCancel: {
            Task { @MainActor in self.leave(key, id) }
        }
    }

    private func start(_ key: String, _ load: @escaping @MainActor () async -> Value?) -> Load {
        let left = loads.filter { $0.value.waiting == 0 }.sorted { $0.value.left < $1.value.left }
        for (key, unwanted) in left.dropLast(kept) {
            unwanted.task.cancel()
            // Gone at once, so a view that comes back starts a new load instead of getting nothing from this one.
            loads[key] = nil
        }
        lastId += 1
        let id = lastId
        let running = Load(id: id, task: Task {
            let value = await load()
            // A stopped load is no longer here, and a new one may have its place.
            if loads[key]?.id == id { loads[key] = nil }
            return value
        })
        loads[key] = running
        return running
    }

    /// One view fewer waits for the load [id] of [key], unless that load has ended.
    func leave(_ key: String, _ id: Int) {
        guard loads[key]?.id == id else { return }
        departures += 1
        loads[key]?.waiting -= 1
        loads[key]?.left = departures
    }
}
