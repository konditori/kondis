import KondisCore
import Testing
import UIKit
@testable import Kondis

@MainActor
struct ImageLoaderTests {
    private func photo(width: CGFloat, height: CGFloat) throws -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { context in
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        return try #require(image.jpegData(compressionQuality: 0.8))
    }

    @Test func aTileDecodesNoMoreThanItNeeds() async throws {
        let data = try photo(width: 1440, height: 1080)
        let box = try #require(ImageBox(width: 130, height: 170, scale: 3))
        let tile = try #require(await ImageLoader.decode(data, filling: box))
        #expect(tile.size.width == 683)
        #expect((512 ... 513).contains(tile.size.height))

        let whole = try #require(await ImageLoader.decode(data, filling: nil))
        #expect(whole.size == CGSize(width: 1440, height: 1080))
        #expect(await ImageLoader.decode(Data("not an image".utf8), filling: box) == nil)
    }
}
