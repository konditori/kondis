import Foundation

/// The server's job queues, in the order the admin screen lists them, as the Android client's JobQueuesScreen.
public enum JobQueue: String, CaseIterable, Hashable, Identifiable, Sendable {
    case activityParsing
    case activityEnrichment
    case activityRanking
    case backgroundTask
    case imageProcessing
    case videoProcessing
    case storage

    public var id: String { rawValue }

    public var labelKey: String {
        switch self {
        case .activityParsing: "activity_processing"
        case .activityEnrichment: "activity_enrichment"
        case .activityRanking: "activity_ranking"
        case .backgroundTask: "imports_and_tasks"
        case .imageProcessing: "image_processing"
        case .videoProcessing: "video_processing"
        case .storage: "storage_tasks"
        }
    }

    public var descriptionKey: String {
        switch self {
        case .activityParsing: "activity_processing_description"
        case .activityEnrichment: "activity_enrichment_description"
        case .activityRanking: "activity_ranking_description"
        case .backgroundTask: "imports_and_tasks_description"
        case .imageProcessing: "image_processing_description"
        case .videoProcessing: "video_processing_description"
        case .storage: "storage_tasks_description"
        }
    }

    /// The SF Symbol for the queue's card.
    public var systemImage: String {
        switch self {
        case .activityParsing: "timer"
        case .activityEnrichment: "chart.xyaxis.line"
        case .activityRanking: "trophy"
        case .backgroundTask: "archivebox"
        case .imageProcessing: "photo"
        case .videoProcessing: "film"
        case .storage: "externaldrive"
        }
    }
}

/// A command `PUT jobs/{name}` accepts.
public enum JobQueueCommand: String, CaseIterable, Hashable, Sendable {
    case pause
    case resume
    /// Removes every waiting job; running jobs finish.
    case empty
    case clearFailed = "clear-failed"
}

extension AllJobStatusResponse {
    /// [queue]'s status, or nil when the server does not run that queue (an older server lacks some).
    public func status(of queue: JobQueue) -> QueueStatusResponse? {
        switch queue {
        case .activityParsing: activityParsing
        case .activityEnrichment: activityEnrichment
        case .activityRanking: activityRanking
        case .backgroundTask: backgroundTask
        case .imageProcessing: imageProcessing
        case .videoProcessing: videoProcessing
        case .storage: storage
        }
    }

    /// The queues the server reported, in the admin screen's order.
    public var queues: [JobQueue] { JobQueue.allCases.filter { status(of: $0) != nil } }

    /// This status with [queue]'s replaced, as a queue command answers with the queue's new status.
    public func replacing(_ queue: JobQueue, with status: QueueStatusResponse) -> AllJobStatusResponse {
        var copy = self
        switch queue {
        case .activityParsing: copy.activityParsing = status
        case .activityEnrichment: copy.activityEnrichment = status
        case .activityRanking: copy.activityRanking = status
        case .backgroundTask: copy.backgroundTask = status
        case .imageProcessing: copy.imageProcessing = status
        case .videoProcessing: copy.videoProcessing = status
        case .storage: copy.storage = status
        }
        return copy
    }
}

/// The translation key of a job's status.
public func jobStatusKey(_ status: String) -> String {
    switch status {
    case "queued": "job_status_queued"
    case "running": "job_status_running"
    case "succeeded": "job_status_succeeded"
    case "failed": "job_status_failed"
    default: "job_status_skipped"
    }
}

/// A job's name split into words: "activityMetricCompute" reads "activity Metric Compute".
public func jobDisplayName(_ name: String) -> String {
    var result = ""
    var previous: Character?
    for character in name {
        if let previous, previous.isLowercase || previous.isNumber, character.isUppercase {
            result.append(" ")
        }
        result.append(character)
        previous = character
    }
    return result
}

/// How long a job ran: "850 ms", "12s" or "3m 5s".
public func formatJobDuration(_ milliseconds: Int64?) -> String {
    guard let milliseconds else { return "—" }
    if milliseconds < 1000 { return "\(milliseconds) ms" }
    if milliseconds < 60000 { return "\(milliseconds / 1000)s" }
    return "\(milliseconds / 60000)m \((milliseconds % 60000) / 1000)s"
}

/// When a job started, such as "Dec 16, 14:05", or the value itself when it does not parse.
public func formatJobTimestamp(_ value: String, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
    guard let date = KondisDate.parse(value) else { return value }
    return FormatterCache.shared.string(from: date, .pattern("MMM d, HH:mm"), locale: locale, timeZone: timeZone)
}
