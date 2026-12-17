import Foundation

/// The four steps every client shows for an import, in order.
public enum TakeoutStep: Int, CaseIterable, Hashable, Identifiable, Sendable {
    case upload
    case check
    case unpack
    case importing

    public var id: Int { rawValue }

    public var labelKey: String {
        switch self {
        case .upload: "takeout_step_upload"
        case .check: "takeout_step_check"
        case .unpack: "takeout_step_unpack"
        case .importing: "takeout_step_import"
        }
    }

    /// The step's share of the overall percent: upload 0–40, check 40–45, unpack 45–70, import 70–100.
    public var weight: Int {
        switch self {
        case .upload: 40
        case .check: 5
        case .unpack: 25
        case .importing: 30
        }
    }

    /// The overall percent where the step starts.
    public var start: Int { Self.allCases.prefix(while: { $0 != self }).reduce(0) { $0 + $1.weight } }
}

public enum TakeoutStepState: Hashable, Sendable {
    case pending
    case active
    case done
}

/// One step's line in the list and segment in the bar.
public struct TakeoutStepProgress: Hashable, Identifiable, Sendable {
    public var step: TakeoutStep
    public var state: TakeoutStepState
    /// How far the step is, 0…1; nil while it runs without a measure (checking the archive).
    public var fraction: Double?

    public var id: Int { step.rawValue }

    public init(step: TakeoutStep, state: TakeoutStepState, fraction: Double?) {
        self.step = step
        self.state = state
        self.fraction = fraction
    }

    /// The step's own percent, shown beside it while it runs.
    public var percent: Int? { fraction.map { Int(($0 * 100).rounded()) } }
}

/// What the progress card shows for an import: the steps, the current one and the overall percent.
public struct TakeoutProgress: Hashable, Sendable {
    public var steps: [TakeoutStepProgress]
    /// The step the import is at; nil once it completed.
    public var current: TakeoutStep?
    /// The overall percent from the import alone, 0…100.
    public var percent: Int

    /// The progress of [item]. [sentBytes], the bytes this device has sent of the archive (counting the chunk on
    /// its way), moves the upload step on between the server's answers.
    public init(_ item: TakeoutImport, sentBytes: Int64? = nil) {
        let stage = takeoutStage(item)
        let uploadFraction: Double = {
            guard let archive = item.archive, archive.size > 0 else { return stage == .upload ? 0 : 1 }
            let bytes = max(archive.received, min(sentBytes ?? 0, archive.size))
            return min(1, Double(bytes) / Double(archive.size))
        }()
        let total = item.total ?? 0
        let unpackFraction = total > 0 ? min(1, Double(item.uploaded) / Double(total)) : 0
        let importFraction = total > 0 ? min(1, Double(item.processed) / Double(total)) : 0

        steps = TakeoutStep.allCases.map { step in
            let state: TakeoutStepState
            if let stage {
                if step.rawValue < stage.rawValue {
                    state = .done
                } else if step == stage {
                    state = .active
                } else if step == .importing, stage == .unpack, item.status == .uploading {
                    // Activities finish importing while others still unpack.
                    state = .active
                } else {
                    state = .pending
                }
            } else {
                state = .done
            }
            let fraction: Double? = switch (state, step) {
            case (.done, _): 1
            case (.pending, _): 0
            case (.active, .upload): uploadFraction
            case (.active, .check): nil
            case (.active, .unpack): unpackFraction
            case (.active, .importing): importFraction
            }
            return TakeoutStepProgress(step: step, state: state, fraction: fraction)
        }
        current = stage

        percent = switch stage {
        case nil: 100
        case .upload: Int((Double(TakeoutStep.upload.weight) * uploadFraction).rounded())
        case .check: TakeoutStep.check.start
        case .unpack: TakeoutStep.unpack.start + Int((Double(TakeoutStep.unpack.weight) * unpackFraction).rounded())
        case .importing:
            TakeoutStep.importing.start + Int((Double(TakeoutStep.importing.weight) * importFraction).rounded())
        }
    }

    /// The step number (1…4) the import is at, for "Step 3 of 4".
    public var stepNumber: Int { (current?.rawValue ?? TakeoutStep.allCases.count - 1) + 1 }

    /// The percent to show after [previous]: it never moves backwards while one import runs.
    public func percent(after previous: Int) -> Int { max(percent, min(previous, 100)) }
}

/// The step [item] is at: the one its status names, or for a failed or cancelled import the one it stopped in.
/// Nil once it completed.
public func takeoutStage(_ item: TakeoutImport) -> TakeoutStep? {
    switch item.status {
    case .receiving: return .upload
    case .scanning: return .check
    case .uploading: return .unpack
    case .processing: return .importing
    case .completed: return nil
    case .failed, .cancelled:
        if let archive = item.archive, archive.received < archive.size { return .upload }
        guard let total = item.total else { return .check }
        return item.uploaded < total ? .unpack : .importing
    }
}

/// The import to show when the screen opens: the newest one, if it still runs or finished within [window]
/// seconds of [now]. [imports] come newest first.
public func takeoutImportToShow(_ imports: [TakeoutImport], now: Date, window: TimeInterval = 3600) -> TakeoutImport? {
    guard let newest = imports.first else { return nil }
    guard newest.status.isFinished else { return newest }
    guard let finished = KondisDate.parse(newest.updatedAt) else { return nil }
    return now.timeIntervalSince(finished) <= window ? newest : nil
}

/// Whether the file the user picked is the one [archive] started with: the same name and size.
public func takeoutFileMatches(_ archive: TakeoutArchive, name: String, size: Int64) -> Bool {
    archive.name == name && archive.size == size
}

/// The pause before the next check of a running import: 1 s after a change, then half again as long each time
/// nothing changed, up to 5 s.
public func takeoutPollDelay(after previous: TimeInterval?, changed: Bool) -> TimeInterval {
    guard let previous, !changed else { return 1 }
    return min(5, max(1, previous * 1.5))
}

/// The upload's speed over the last few seconds, and the time left at that speed.
public struct TakeoutSpeedometer: Hashable, Sendable {
    private struct Sample: Hashable {
        var time: TimeInterval
        var bytes: Int64
    }

    /// The seconds of samples the speed averages over.
    public var window: TimeInterval
    private var samples: [Sample] = []

    public init(window: TimeInterval = 20) {
        self.window = window
    }

    /// Notes that [bytes] of the archive had been sent at [time] (seconds on any steady clock).
    public mutating func record(bytes: Int64, at time: TimeInterval) {
        if let last = samples.last, bytes < last.bytes { samples.removeAll() }
        samples.append(Sample(time: time, bytes: bytes))
        // Keep one sample older than the window, so the average always spans it.
        while samples.count > 2, samples[1].time <= time - window { samples.removeFirst() }
    }

    /// Starts over, as after a pause in which nothing was sent.
    public mutating func reset() { samples.removeAll() }

    /// Bytes per second, once at least a second of sending has been seen.
    public var bytesPerSecond: Double? {
        guard let first = samples.first, let last = samples.last, last.time - first.time >= 1 else { return nil }
        return Double(last.bytes - first.bytes) / (last.time - first.time)
    }

    /// The seconds the [remaining] bytes take at the current speed.
    public func secondsLeft(remaining: Int64) -> TimeInterval? {
        guard let speed = bytesPerSecond, speed > 0 else { return nil }
        return Double(max(0, remaining)) / speed
    }
}

/// A size in decimal megabytes, as "54 MB", or gigabytes from 1 GB on, as "1.25 GB".
public func formatTakeoutBytes(_ bytes: Int64, locale: Locale = .current) -> String {
    let megabytes = Double(max(0, bytes)) / 1_000_000
    if megabytes < 1000 { return String(format: "%.0f MB", locale: locale, megabytes) }
    let gigabytes = megabytes / 1000
    return String(format: gigabytes < 10 ? "%.2f GB" : "%.1f GB", locale: locale, gigabytes)
}

/// An upload speed, as "17 MB/s" or "2.4 MB/s"; a dash before there is one.
public func formatTakeoutSpeed(_ bytesPerSecond: Double?, locale: Locale = .current) -> String {
    guard let bytesPerSecond, bytesPerSecond >= 0 else { return "—" }
    let megabytes = bytesPerSecond / 1_000_000
    return String(format: megabytes < 10 ? "%.1f MB/s" : "%.0f MB/s", locale: locale, megabytes)
}

/// The record that lets an interrupted upload continue: the import and the file it started with, as a bookmark
/// to open again without asking.
public struct TakeoutResumeRecord: Codable, Hashable, Sendable {
    public var importId: String
    public var name: String
    public var size: Int64
    public var bookmark: Data
    /// The account the upload belongs to ([AppSettings.accountKey]), so another account never resumes it.
    public var accountKey: String?

    public init(importId: String, name: String, size: Int64, bookmark: Data, accountKey: String?) {
        self.importId = importId
        self.name = name
        self.size = size
        self.bookmark = bookmark
        self.accountKey = accountKey
    }

    /// Whether this record resumes [item]: the same import, still receiving, from the same file.
    public func resumes(_ item: TakeoutImport, accountKey: String?) -> Bool {
        guard item.status == .receiving, item.importId == importId, self.accountKey == accountKey,
              let archive = item.archive
        else { return false }
        return takeoutFileMatches(archive, name: name, size: size)
    }
}
