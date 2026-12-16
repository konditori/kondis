import Foundation
import Testing
@testable import KondisCore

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
}
