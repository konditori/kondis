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
        #expect(JobQueue.allCases.map(\.rawValue) == [
            "activityParsing", "activityEnrichment", "activityRanking", "backgroundTask", "imageProcessing",
            "videoProcessing", "storage",
        ])
        #expect(status.status(of: .backgroundTask)?.jobCounts.failed == 3)
        #expect(status.status(of: .imageProcessing)?.queueStatus.paused == true)
        // An older server lacks these queues, and the screen shows no card for them.
        #expect(status.status(of: .videoProcessing) == nil)
        #expect(status.status(of: .activityEnrichment) == nil)
        #expect(status.status(of: .activityRanking) == nil)
        #expect(status.queues == [.activityParsing, .backgroundTask, .imageProcessing, .storage])
    }

    @Test func newerQueuesHaveTheirOwnCards() throws {
        let json = """
        {"activityParsing":\(queue(paused: false, failed: 0)),"backgroundTask":\(queue(paused: false, failed: 0)),
         "imageProcessing":\(queue(paused: false, failed: 0)),"storage":\(queue(paused: false, failed: 0)),
         "videoProcessing":\(queue(paused: true, failed: 2)),
         "activityEnrichment":\(queue(paused: false, failed: 4)),"activityRanking":\(queue(paused: true, failed: 5))}
        """
        let status = try KondisJSON.decoder().decode(AllJobStatusResponse.self, from: Data(json.utf8))
        #expect(status.queues == JobQueue.allCases)
        #expect(status.status(of: .videoProcessing)?.jobCounts.failed == 2)
        #expect(status.status(of: .activityEnrichment)?.jobCounts.failed == 4)
        #expect(status.status(of: .activityRanking)?.jobCounts.failed == 5)
        var resumed = try #require(status.status(of: .videoProcessing))
        resumed.queueStatus.paused = false
        #expect(status.replacing(.videoProcessing, with: resumed).videoProcessing?.queueStatus.paused == false)
    }

    @Test func aCommandsAnswerReplacesOnlyItsQueue() throws {
        let status = try status()
        var paused = try #require(status.status(of: .activityParsing))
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

    @Test func timestampsFallBackToTheRawValue() {
        let utc = TimeZone(identifier: "UTC")!
        #expect(formatJobTimestamp("2026-12-16T14:05:00Z", locale: Locale(identifier: "en_US"), timeZone: utc)
            == "Dec 16, 14:05")
        #expect(formatJobTimestamp("soon") == "soon")
    }
}
