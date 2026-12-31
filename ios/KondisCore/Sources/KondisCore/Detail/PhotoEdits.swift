import Foundation

/// What saving the activity editor's photos asks of the server, as the Android and web clients work it out.
public struct PhotoChanges: Equatable, Sendable {
    /// The photos the athlete removed.
    public var remove: [String]
    /// The photos whose place changed, each with its new sort order.
    public var reorder: [PhotoPlace]

    public init(remove: [String] = [], reorder: [PhotoPlace] = []) {
        self.remove = remove
        self.reorder = reorder
    }

    public var isEmpty: Bool { remove.isEmpty && reorder.isEmpty }

    /// A photo and its new place among the activity's photos.
    public struct PhotoPlace: Equatable, Sendable {
        public var id: String
        public var sortOrder: Int

        public init(id: String, sortOrder: Int) {
            self.id = id
            self.sortOrder = sortOrder
        }
    }

    /// The requests that turn the activity's photos into the ones the athlete kept, in the order they left them.
    /// When the kept photos are still in their old order, the server's sort orders stand, gaps and all; once the
    /// order changes, the kept photos are numbered from zero and only those whose number moved are sent.
    public static func between(original: [ActivityImage], kept: [String]) -> PhotoChanges {
        let keptIds = Set(kept)
        let remove = original.map(\.id).filter { !keptIds.contains($0) }
        let known = Dictionary(original.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let order = kept.filter { known[$0] != nil }
        let before = original.map(\.id).filter(keptIds.contains)
        guard order != before else { return PhotoChanges(remove: remove) }
        let reorder = order.enumerated().compactMap { sortOrder, id in
            known[id]?.sortOrder == sortOrder ? nil : PhotoPlace(id: id, sortOrder: sortOrder)
        }
        return PhotoChanges(remove: remove, reorder: reorder)
    }

    /// How many photos are saved at once: enough to hide the round trips, and it leaves connections for the rest.
    private static let atOnce = 4

    /// Saves the changes, a few photos at a time: first every removal, then every move. Each request is about one
    /// photo and names its final place, so the order they arrive in does not matter. After a failure no more are
    /// sent, and it is thrown once the ones already on their way have ended, so that what the server has then stays
    /// as it is. A photo that is gone already (404) is no failure: an earlier try that failed later on removed it,
    /// or another device did.
    public func send(
        remove removePhoto: @escaping @Sendable (String) async throws -> Void,
        reorder movePhoto: @escaping @Sendable (PhotoPlace) async throws -> Void
    ) async throws {
        try await Self.sendEach(remove, removePhoto)
        try await Self.sendEach(reorder, movePhoto)
    }

    private static func sendEach<Item: Sendable>(
        _ items: [Item],
        _ send: @escaping @Sendable (Item) async throws -> Void
    ) async throws {
        var waiting = items.makeIterator()
        var failure: (any Error)?
        await withTaskGroup(of: (any Error)?.self) { group in
            func sendNext() {
                guard failure == nil, !Task.isCancelled, let item = waiting.next() else { return }
                group.addTask {
                    do {
                        try await send(item)
                        return nil
                    } catch {
                        return isHTTPStatus(error, [404]) ? nil : error
                    }
                }
            }
            for _ in 0 ..< atOnce { sendNext() }
            while let ended = await group.next() {
                if failure == nil { failure = ended }
                sendNext()
            }
        }
        if let failure { throw failure }
        try Task.checkCancellation()
    }
}
