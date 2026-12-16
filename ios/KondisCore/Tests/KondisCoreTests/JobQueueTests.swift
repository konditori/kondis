import Foundation
import Testing
@testable import KondisCore

struct JobQueueTests {
    private func queue(paused: Bool, failed: Int) -> String {
        """
        {"jobCounts":{"active":1,"queued":2,"deferred":0,"ready":2,"failed":\(failed),"total":9},
         "queueStatus":{"paused":\(paused)}}
        """
    }

    private func status() throws -> AllJobStatusResponse {
        let json = """
        {"activityParsing":\(queue(paused: false, failed: 0)),"backgroundTask":\(queue(paused: false, failed: 3)),
         "imageProcessing":\(queue(paused: true, failed: 0)),"storage":\(queue(paused: false, failed: 0))}
        """
        return try KondisJSON.decoder().decode(AllJobStatusResponse.self, from: Data(json.utf8))
    }

    @Test func everyQueueOfTheResponseHasACard() throws {
        let status = try status()
        #expect(JobQueue.allCases.map(\.rawValue) == ["activityParsing", "backgroundTask", "imageProcessing", "storage"])
        #expect(status.status(of: .backgroundTask).jobCounts.failed == 3)
        #expect(status.status(of: .imageProcessing).queueStatus.paused)
    }

    @Test func aCommandsAnswerReplacesOnlyItsQueue() throws {
        let status = try status()
        var paused = status.status(of: .activityParsing)
        paused.queueStatus.paused = true
        let updated = status.replacing(.activityParsing, with: paused)
        #expect(updated.activityParsing.queueStatus.paused)
        #expect(updated.backgroundTask == status.backgroundTask)
    }

    @Test func commandsUseTheServersNames() {
        #expect(JobQueueCommand.allCases.map(\.rawValue) == ["pause", "resume", "empty", "clear-failed"])
    }

    @Test func jobNamesSplitIntoWords() {
        #expect(jobDisplayName("activityMetricCompute") == "activity Metric Compute")
        #expect(jobDisplayName("file2Delete") == "file2 Delete")
        #expect(jobDisplayName("ABC") == "ABC")
    }

    @Test func durationsReadInTheLargestSensibleUnit() {
        #expect(formatJobDuration(nil) == "—")
        #expect(formatJobDuration(850) == "850 ms")
        #expect(formatJobDuration(12400) == "12s")
        #expect(formatJobDuration(185_000) == "3m 5s")
    }

    @Test func statusesAndQueuesHaveLabels() {
        #expect(jobStatusKey("running") == "job_status_running")
        #expect(jobStatusKey("something-new") == "job_status_skipped")
        #expect(jobQueueLabelKey("storage") == "storage_tasks")
        #expect(jobQueueLabelKey("mystery") == nil)
    }

    @Test func timestampsFallBackToTheRawValue() {
        let utc = TimeZone(identifier: "UTC")!
        #expect(formatJobTimestamp("2026-12-16T14:05:00Z", locale: Locale(identifier: "en_US"), timeZone: utc)
            == "Dec 16, 14:05")
        #expect(formatJobTimestamp("soon") == "soon")
    }
}
