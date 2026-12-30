import Testing
@testable import KondisCore

struct ServerURLTests {
    @Test func rejectsAPIPaths() {
        #expect(throws: KondisError.self) { try ServerURL.normalize("http://kondis.example/api/v1") }
        #expect(throws: KondisError.self) { try ServerURL.normalize("https://kondis.example/api/v1") }
        #expect(throws: KondisError.self) { try ServerURL.normalize("kondis.example.com/api/v1") }
    }

    @Test func addressWithoutSchemeAssumesHTTPS() throws {
        #expect(try ServerURL.normalize("kondis.example.com") == "https://kondis.example.com")
        #expect(try ServerURL.normalize("localhost") == "https://localhost")
        #expect(try ServerURL.normalize("kondis.example.com:8443") == "https://kondis.example.com:8443")
        #expect(try ServerURL.normalize("localhost:2293") == "https://localhost:2293")
    }

    @Test func ipAddressIsNotReadAsAScheme() throws {
        #expect(try ServerURL.normalize("192.168.1.10:2293") == "https://192.168.1.10:2293")
        #expect(try ServerURL.normalize("192.168.1.10") == "https://192.168.1.10")
        #expect(try ServerURL.normalize("[::1]:2293") == "https://[::1]:2293")
    }

    @Test func explicitSchemeIsKept() throws {
        #expect(try ServerURL.normalize("http://192.168.1.10:2293") == "http://192.168.1.10:2293")
        #expect(try ServerURL.normalize("http://kondis.example.com") == "http://kondis.example.com")
        #expect(try ServerURL.normalize("HTTPS://Kondis.Example.com") == "https://kondis.example.com")
        #expect(try ServerURL.normalize("Http://kondis.example.com") == "http://kondis.example.com")
    }

    @Test func whitespaceAndTrailingSlashesAreDropped() throws {
        #expect(try ServerURL.normalize("  kondis.example.com\n") == "https://kondis.example.com")
        #expect(try ServerURL.normalize("\thttp://192.168.1.10:2293 ") == "http://192.168.1.10:2293")
        #expect(try ServerURL.normalize("kondis.example.com/") == "https://kondis.example.com")
        #expect(try ServerURL.normalize("http://192.168.1.10:2293//") == "http://192.168.1.10:2293")
    }

    @Test func otherSchemesAndMalformedAddressesAreRejected() {
        #expect(throws: KondisError.self) { try ServerURL.normalize("ftp://kondis.example.com") }
        #expect(throws: KondisError.self) { try ServerURL.normalize("://kondis.example.com") }
        #expect(throws: KondisError.self) { try ServerURL.normalize("") }
        #expect(throws: KondisError.self) { try ServerURL.normalize("   ") }
        #expect(throws: KondisError.self) { try ServerURL.normalize("kondis example.com") }
    }

    @Test func kondisTokenUsesItsOwnHeader() {
        #expect(KondisAPI.authHeaders(accessToken: "kondis-token", externalAccessToken: nil)
            == ["X-Kondis-Authorization": "Bearer kondis-token"])
        #expect(KondisAPI.authHeaders(accessToken: nil, externalAccessToken: "cf-access-token")
            == ["Authorization": "Bearer cf-access-token"])
        #expect(KondisAPI.authHeaders(accessToken: "kondis-token", externalAccessToken: "cf-access-token")
            == ["Authorization": "Bearer cf-access-token", "X-Kondis-Authorization": "Bearer kondis-token"])
        #expect(KondisAPI.authHeaders(accessToken: nil, externalAccessToken: nil).isEmpty)
    }

    @Test func apiURLsKeepIdsInOneSegment() throws {
        let api = try KondisAPI(root: "https://kondis.example")
        #expect(try api.url("activities/\("a/b".pathSegment)").absoluteString
            == "https://kondis.example/api/v1/activities/a%2Fb")
        #expect(try api.url("feed", query: [("cursor", nil), ("limit", "50")]).absoluteString
            == "https://kondis.example/api/v1/feed?limit=50")
        #expect(try api.url("feed", query: [("search", "5k+strides & more")]).absoluteString
            == "https://kondis.example/api/v1/feed?search=5k%2Bstrides%20%26%20more")
    }

    @Test func returnedPathsResolveOnlyOnTheSameServer() throws {
        let api = try KondisAPI(root: "https://kondis.example:8443")
        #expect(api.resolve("/api/v1/activities/1/images/2/thumbnail")?.absoluteString
            == "https://kondis.example:8443/api/v1/activities/1/images/2/thumbnail")
        #expect(api.resolve("https://evil.example/steal") == nil)
        #expect(api.resolve("http://kondis.example:8443/x") == nil)
    }
}
