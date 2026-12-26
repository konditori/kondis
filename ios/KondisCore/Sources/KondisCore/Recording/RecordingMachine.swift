import Foundation

/// The recording state machine: start, pause, resume, elapsed time, distance and the checkpoint written to
/// [store], so a recording outlives the app being killed. The Android client's RecordingManager; the app's
/// RecordingManager hosts one and adds location, live tracking and saving.
///
/// Not thread-safe: the app drives it from the main actor.
public final class RecordingMachine {
    public private(set) var state: RecordingState

    private let store: RecordingPersistence
    private let now: () -> Date
    private var activeSince: Date?
    private var elapsedBeforeActive: Int64
    private var lastPersistedAt = Date.distantPast
    /// Where the counted distance ends. Steps too short to count add up from here until they do.
    private var lastCounted: TrackPoint?

    /// A new fix arrives every second. Writing to the disk that often is wasted work, so the recording is
    /// checkpointed every few seconds and on every mode change.
    public static let checkpointInterval: TimeInterval = 10
    /// Fixes less accurate than this (metres) are dropped.
    public static let maxAccuracyMeters: Float = 50
    /// Segments outside this range (metres) add no distance: shorter is stationary jitter, longer a GPS
    /// teleport.
    public static let plausibleSegment: ClosedRange<Double> = 1.5 ... 250

    public init(store: RecordingPersistence, now: @escaping () -> Date = Date.init) {
        self.store = store
        self.now = now
        let restored = store.load()
        state = restored?.state ?? RecordingState()
        lastCounted = restored?.state.points.last
        // Time goes on from the checkpoint: nothing was recorded while the app was not running, maybe for hours.
        activeSince = restored?.activeSince.map { _ in now() }
        elapsedBeforeActive = restored?.state.elapsedSeconds ?? 0
        // Earlier versions of the app ended a recording that could not be saved with an error; it can be saved again.
        if state.mode == .error, state.hasLocation { state.mode = .saving }
    }

    /// Starts a new recording of [sport]; false when one is already under way.
    @discardableResult
    public func start(sport: String = "run") -> Bool {
        guard state.mode == .idle || state.mode == .saved else { return false }
        let startedAt = now()
        activeSince = startedAt
        elapsedBeforeActive = 0
        lastCounted = nil
        state = RecordingState(
            mode: .recording,
            startedAt: startedAt,
            sport: sport,
            liveSessionId: UUID().uuidString.lowercased()
        )
        persist()
        return true
    }

    public func pause() {
        guard state.mode == .recording else { return }
        updateElapsed()
        elapsedBeforeActive = state.elapsedSeconds
        activeSince = nil
        state.mode = .paused
        persist()
    }

    public func resume() {
        guard state.mode == .paused else { return }
        activeSince = now()
        state.mode = .recording
        state.errorMessage = nil
        persist()
    }

    /// Brings the elapsed time up to now; the app calls this every second.
    public func tick() {
        guard state.mode == .recording else { return }
        updateElapsed()
        // Also without new points, so that a restart does not lose the time spent standing still.
        persistNowAndThen()
    }

    public func addPoint(_ point: TrackPoint) {
        guard state.mode == .recording, point.accuracyMeters <= Self.maxAccuracyMeters else { return }
        if let previous = lastCounted {
            let segment = distanceMeters(from: previous, to: point)
            // Stationary jitter waits, and a GPS teleport adds nothing but goes on from where it landed.
            if Self.plausibleSegment.contains(segment) { state.distanceMeters += segment }
            if segment >= Self.plausibleSegment.lowerBound { lastCounted = point }
        } else {
            lastCounted = point
        }
        state.points.append(point)
        persistNowAndThen()
    }

    /// Stops the clock and moves to the review of the finished recording; returns what is to be saved, or
    /// nil when nothing is being recorded.
    @discardableResult
    public func beginSaving() -> RecordingState? {
        guard state.mode == .recording || state.mode == .paused else { return nil }
        updateElapsed()
        state.mode = .saving
        state.errorMessage = nil
        activeSince = nil
        persist()
        return state
    }

    /// The recording is safely queued for upload; the checkpoint is no longer needed.
    public func saved() {
        state.mode = .saved
        store.clear()
    }

    /// Shows `message` without ending a recording that has points: one being saved stays in its review, to save
    /// again, and a running one pauses. Only a recording with nothing in it becomes an error to dismiss.
    public func fail(_ message: String) {
        switch state.mode {
        case .saved: return
        case .saving: break
        case .recording where state.hasLocation, .paused where state.hasLocation: pause()
        case .recording, .paused, .idle, .error: state.mode = .error
        }
        state.errorMessage = message
        persist()
    }

    public func reset() {
        activeSince = nil
        elapsedBeforeActive = 0
        state = RecordingState()
        store.clear()
    }

    private func updateElapsed() {
        guard let since = activeSince else { return }
        let activeElapsed = max(0, wholeSeconds(from: since, to: now()))
        state.elapsedSeconds = elapsedBeforeActive + activeElapsed
    }

    private func persistNowAndThen() {
        if now().timeIntervalSince(lastPersistedAt) >= Self.checkpointInterval { persist() }
    }

    private func persist() {
        lastPersistedAt = now()
        store.save(state, activeSince: activeSince, elapsedBeforeActive: elapsedBeforeActive)
    }
}
