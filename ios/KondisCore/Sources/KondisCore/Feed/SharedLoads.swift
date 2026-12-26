/// Loads that several views may wait for, by key. However many ask for a key at the same time, it loads once.
///
/// A load that every view has left goes on while nothing else has to load, as the view often comes back. When
/// another load starts it is stopped, so what is on screen does not share the connection with what was scrolled past.
@MainActor
public final class SharedLoads<Value: Sendable> {
    struct Load {
        let id: Int
        let task: Task<Value?, Never>
        var waiting = 0
    }

    private(set) var loads: [String: Load] = [:]
    private var lastId = 0

    public init() {}

    /// What [load] returns, or what the load already running for [key] does. A caller counts as waiting until its
    /// own task is cancelled. When [load] is stopped, its task is cancelled.
    public func value(for key: String, load: @escaping @MainActor () async -> Value?) async -> Value? {
        let running = loads[key] ?? start(key, load)
        let id = running.id
        loads[key]?.waiting += 1
        return await withTaskCancellationHandler {
            await running.task.value
        } onCancel: {
            Task { @MainActor in self.leave(key, id) }
        }
    }

    private func start(_ key: String, _ load: @escaping @MainActor () async -> Value?) -> Load {
        for (left, unwanted) in loads where unwanted.waiting == 0 {
            unwanted.task.cancel()
            // Gone at once, so a view that comes back starts a new load instead of getting nothing from this one.
            loads[left] = nil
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

    private func leave(_ key: String, _ id: Int) {
        guard loads[key]?.id == id else { return }
        loads[key]?.waiting -= 1
    }
}
