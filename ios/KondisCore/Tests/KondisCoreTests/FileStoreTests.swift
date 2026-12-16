import Foundation
import Testing
@testable import KondisCore

struct FileStoreTests {
    @Test func savesUpdatesAndClears() async throws {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString).appendingPathComponent("store.json")
        let store = JSONFileStore<[String]>(url: url)
        #expect(await store.load() == nil)
        try await store.save(["a"])
        try await store.update(default: []) { $0.append("b") }
        #expect(await store.load() == ["a", "b"])
        await store.clear()
        #expect(await store.load() == nil)
    }
}
