import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

/// Answers every request with one canned response and remembers what it was sent.
final class FakeTransport: HTTPTransport, @unchecked Sendable {
    var status = 200
    var body = Data("{}".utf8)
    private(set) var requests: [URLRequest] = []

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        return (body, response)
    }
}

struct APIClientTests {
    @Test func sendsCredentialsAndDecodes() async throws {
        let transport = FakeTransport()
        transport.body = Data(#"{"liked":true,"likeCount":3}"#.utf8)
        let api = try KondisAPI(root: "kondis.example", accessToken: "tok", transport: transport)
        let state = try await api.like(id: "a1")
        #expect(state == LikeState(liked: true, likeCount: 3))
        let request = try #require(transport.requests.first)
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.absoluteString == "https://kondis.example/api/v1/activities/a1/like")
        #expect(request.value(forHTTPHeaderField: "X-Kondis-Authorization") == "Bearer tok")
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
    }

    @Test func errorStatusThrowsHTTPError() async throws {
        let transport = FakeTransport()
        transport.status = 302
        transport.body = Data()
        let api = try KondisAPI(root: "https://kondis.example", transport: transport)
        await #expect(throws: HTTPError.self) { try await api.me() }
    }

    @Test func everyPageOfAPersonsLogIsAskedForWithoutTracks() async throws {
        let transport = FakeTransport()
        transport.body = Data(#"{"activities":[],"nextCursor":"c1","total":0}"#.utf8)
        let api = try KondisAPI(root: "https://kondis.example", transport: transport)
        let first = try await api.personActivities(id: "u1")
        _ = try await api.personActivities(id: "u1", cursor: first.nextCursor)
        #expect(transport.requests.map { $0.url?.absoluteString } == [
            "https://kondis.example/api/v1/people/u1/activities?limit=50&track=none",
            "https://kondis.example/api/v1/people/u1/activities?cursor=c1&limit=50&track=none",
        ])
    }

    @Test func anActivityIsAskedForWithoutWhatNoScreenShows() async throws {
        let transport = FakeTransport()
        transport.body = Data("""
        {"id":"a1","sport":"run","startedAt":"2026-03-31T20:00:00Z","heatmapRoute":null,
         "track":{"type":"LineString","coordinates":[[18,59],[18.1,59.1]]},
         "analysis":{"splits":[],"profile":[{"distance":0,"time":0,"altitude":3,"heartRate":null}],"route":[]}}
        """.utf8)
        let api = try KondisAPI(root: "https://kondis.example", transport: transport)
        let detail = try await api.activity(id: "a1")
        #expect(detail.analysis?.profile.count == 1)
        #expect(try await api.recordedTrack(id: "a1") == detail.track)
        #expect(transport.requests.map { $0.url?.absoluteString } == [
            "https://kondis.example/api/v1/activities/a1?track=simplified&analysis=profile",
            "https://kondis.example/api/v1/activities/a1?analysis=none",
        ])
    }

    @Test func anOlderServerSendsTheWholeActivity() async throws {
        let transport = FakeTransport()
        transport.body = Data("""
        {"id":"a1","sport":"run","startedAt":"2026-03-31T20:00:00Z",
         "track":{"type":"LineString","coordinates":[[18,59],[18.05,59.05],[18.1,59.1]]},
         "analysis":{"splits":[],"profile":[],"route":[{"time":0,"coordinate":[18,59]}]}}
        """.utf8)
        let api = try KondisAPI(root: "https://kondis.example", transport: transport)
        #expect(try await api.activity(id: "a1").track?.coordinates.count == 3)
        #expect(try await api.recordedTrack(id: "a1")?.coordinates.count == 3)
    }

    @Test func activityImageGoesAsRawBodyWithDetailsInQuery() async throws {
        let transport = FakeTransport()
        transport.body = Data(#"{"id":"i1","caption":"Hi","sortOrder":0,"status":"pending"}"#.utf8)
        let api = try KondisAPI(root: "https://kondis.example", transport: transport)
        let jpeg = Data([0xFF, 0xD8, 0xFF, 0x00])
        _ = try? await api.uploadActivityImage(
            id: "a1",
            file: MultipartFile(fileName: "finish.jpg", mimeType: "image/jpeg", data: jpeg),
            caption: "Hi"
        )
        let request = try #require(transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://kondis.example/api/v1/activities/a1/images?filename=finish.jpg&caption=Hi")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "image/jpeg")
        #expect(request.httpBody == jpeg)
    }

    @Test func movingAPhotoSendsOnlyItsSortOrder() async throws {
        let transport = FakeTransport()
        transport.body = Data(#"{"id":"i1","caption":"Hi","sortOrder":2,"status":"ready"}"#.utf8)
        let api = try KondisAPI(root: "https://kondis.example", transport: transport)
        let image = try await api.updateActivityImageOrder(activityId: "a1", imageId: "i1", sortOrder: 2)
        #expect(image.sortOrder == 2)
        let request = try #require(transport.requests.first)
        #expect(request.httpMethod == "PATCH")
        #expect(request.url?.absoluteString == "https://kondis.example/api/v1/activities/a1/images/i1")
        #expect(request.httpBody.map { String(decoding: $0, as: UTF8.self) } == #"{"sortOrder":2}"#)
    }

    @Test func aRequestInACancelledTaskIsNotSent() async throws {
        // Nothing listens there, so a request that is sent fails to connect instead.
        let request = try URLRequest(url: #require(URL(string: "http://127.0.0.1:9/")))
        let sending = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return try await URLSessionTransport().send(request).0
        }
        let error = await #expect(throws: URLError.self) { try await sending.value }
        #expect(error?.code == .cancelled)
    }

    @Test func multipartBodyHasFieldsAndFile() {
        let body = KondisAPI.multipartBody(
            boundary: "B",
            file: MultipartFile(fileName: "run.gpx", mimeType: "application/gpx+xml", data: Data("<gpx/>".utf8)),
            fields: ["caption": "Hi"]
        )
        let text = String(decoding: body, as: UTF8.self)
        #expect(text.contains("name=\"caption\"\r\n\r\nHi\r\n"))
        #expect(text.contains("filename=\"run.gpx\"\r\nContent-Type: application/gpx+xml\r\n\r\n<gpx/>\r\n--B--"))
    }
}
