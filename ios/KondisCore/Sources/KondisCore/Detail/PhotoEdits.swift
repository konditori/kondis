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
}
