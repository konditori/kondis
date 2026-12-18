import Foundation
import Testing
@testable import KondisCore

struct PhotoEditsTests {
    private let photos = [
        ActivityImage(id: "a", sortOrder: 0),
        ActivityImage(id: "b", sortOrder: 1),
        ActivityImage(id: "c", sortOrder: 2),
    ]

    @Test func untouchedPhotosAskForNothing() {
        #expect(PhotoChanges.between(original: photos, kept: ["a", "b", "c"]).isEmpty)
    }

    @Test func removingAPhotoLeavesTheOthersNumbersAlone() {
        #expect(PhotoChanges.between(original: photos, kept: ["a", "c"]) == PhotoChanges(remove: ["b"]))
    }

    @Test func reorderingSendsOnlyThePhotosThatMoved() {
        #expect(
            PhotoChanges.between(original: photos, kept: ["c", "b", "a"])
                == PhotoChanges(reorder: [.init(id: "c", sortOrder: 0), .init(id: "a", sortOrder: 2)])
        )
    }

    @Test func keptPhotosAreNumberedFromZeroAfterARemovalAndAMove() {
        let gappy = [
            ActivityImage(id: "a", sortOrder: 0),
            ActivityImage(id: "b", sortOrder: 4),
            ActivityImage(id: "c", sortOrder: 9),
        ]
        #expect(
            PhotoChanges.between(original: gappy, kept: ["c", "a"])
                == PhotoChanges(remove: ["b"], reorder: [.init(id: "c", sortOrder: 0), .init(id: "a", sortOrder: 1)])
        )
    }

    @Test func unknownPhotosAreIgnored() {
        #expect(PhotoChanges.between(original: photos, kept: ["a", "z", "b", "c"]).isEmpty)
    }
}
