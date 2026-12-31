import Foundation
import Testing
@testable import KondisCore
#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

struct FailuresTests {
    private func httpError(_ status: Int, _ body: String) -> HTTPError {
        HTTPError(status: status, body: Data(body.utf8))
    }

    @Test func httpFailureGivesStatusAndServerMessage() {
        let error = httpError(409, #"{"message":"Finish the workout first","error":"Conflict","statusCode":409}"#)
        #expect(errorReason(error) == "HTTP 409: Finish the workout first")
    }

    @Test func httpFailureWithoutJSONGivesStatusAlone() {
        #expect(errorReason(httpError(403, "<html><body>Access denied</body></html>")) == "HTTP 403")
    }

    @Test func validationMessagesAreJoined() {
        let error = httpError(400, #"{"message":["name is required","sets must not be empty"]}"#)
        #expect(errorReason(error) == "HTTP 400: name is required; sets must not be empty")
    }

    @Test func otherFailuresGiveTypeAndMessage() {
        #expect(errorReason(KondisError("Workout is gone")) == "Workout is gone")
        struct Broken: Error {}
        #expect(errorReason(Broken()) == "Broken")
    }

    @Test func longReasonIsCutShort() {
        let reason = errorReason(KondisError(String(repeating: "x", count: 500)))
        #expect(reason.count == 200)
        #expect(reason.last == "…")
    }

    @Test func cancellationIsRecognised() {
        #expect(isCancellation(CancellationError()))
        #expect(!isCancellation(KondisError("no")))
    }

    @Test func onlyKondisItselfRejectsTheSession() {
        for status in [401, 403] {
            #expect(rejectsSession(httpError(status, #"{"message":"Sign in","statusCode":\#(status)}"#)))
            // A gateway's sign-in page, a proxy's own JSON, and no body at all.
            #expect(!rejectsSession(httpError(status, "<html><body>Access denied</body></html>")))
            #expect(!rejectsSession(httpError(status, #"{"message":"Access denied"}"#)))
            #expect(!rejectsSession(httpError(status, #"{"error":"Access denied","statusCode":\#(status + 100)}"#)))
            #expect(!rejectsSession(httpError(status, #"[{"statusCode":\#(status)}]"#)))
            #expect(!rejectsSession(httpError(status, "")))
        }
        // The address may lead to another server for now, and an outage passes.
        #expect(!rejectsSession(httpError(404, "404 page not found")))
        #expect(!rejectsSession(httpError(404, #"{"message":"Not found","statusCode":404}"#)))
        #expect(!rejectsSession(httpError(503, #"{"message":"Not now","statusCode":503}"#)))
        #expect(!rejectsSession(URLError(.timedOut)))
    }
}
