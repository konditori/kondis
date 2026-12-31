import Foundation
import KondisCore
import Observation
import UIKit

/// The recording of a GPS activity, from the sport choice to the saved activity. It joins the Android
/// client's RecordingManager (the state, checkpointed by [RecordingMachine]), RecordingService (location and
/// the one-second clock, kept alive in the background by a location session) and RecordingViewModel (title,
/// saving, live tracking). One instance outlives the record screen, so a recording keeps going whatever the
/// screen does.
@Observable
final class RecordingManager {
    static let shared = RecordingManager()

    /// Changes every second while recording. A view that only needs the mode or the route reads those instead.
    private(set) var recording: RecordingState
    private(set) var mode: RecordingMode
    /// The recorded route as the live map draws it.
    private(set) var route = LiveRoute()
    /// The sport for the next recording; a recording keeps the sport it started with.
    private(set) var sport = "run"
    private(set) var title = ""
    private(set) var uploading = false
    /// The server's id of the activity just saved, for the record screen to open once.
    private(set) var savedActivityId: String?
    /// The latest fix, also before the start, so the screen can say whether GPS is ready.
    private(set) var gpsFix: TrackPoint?
    private(set) var locationAccess: LocationAccess = .notDetermined
    /// This account's finished recordings still waiting to upload, newest first.
    private(set) var queuedRecordings: [QueuedRecording] = []

    /// True while an activity is being recorded or paused: the app then shows only the record screen.
    var isActive: Bool { mode.isActive }

    @ObservationIgnored private let machine: RecordingMachine
    @ObservationIgnored private let location = LocationRecorder()
    @ObservationIgnored private let live: LiveTracker
    @ObservationIgnored let uploadQueue: RecordingUploadQueue
    @ObservationIgnored private var ticker: Task<Void, Never>?
    /// Start or Resume was pressed, and waits for the answer to the question about location access.
    @ObservationIgnored private var startWhenAuthorized = false
    @ObservationIgnored private var screenVisible = false
    @ObservationIgnored private var screenLock = RecordingScreenLock()

    /// Core Location may first hand over a cached fix from minutes ago; it says nothing about GPS now, and is not
    /// part of this route.
    private static let maxFixAge: TimeInterval = 10
    private static let api: KondisAPIProvider = { @MainActor in try await AppModel.shared.api() }

    /// The API for as long as [accountKey] is signed in: its recordings must not go to the next account.
    private static func api(of accountKey: String) -> KondisAPIProvider {
        { @MainActor in
            let api = try await AppModel.shared.api()
            guard AppModel.shared.settings.accountKey == accountKey else {
                throw KondisError("The account of the recordings is not signed in any more")
            }
            return api
        }
    }

    init() {
        machine = RecordingMachine(store: RecordingStore(onFailure: { error in
            logFailure("Could not checkpoint the recording", error, logger: RecordingLog.logger)
        }))
        live = LiveTracker(api: Self.api)
        uploadQueue = RecordingUploadQueue(onFailure: { message, error in
            logFailure(message, error, logger: RecordingLog.logger)
        })
        recording = machine.state
        mode = machine.state.mode
        route.update(to: machine.state.points)
        if recording.mode != .idle { sport = recording.sport }
        location.onLocations = { [weak self] points in self?.receive(points) }
        location.onAuthorizationChange = { [weak self] in self?.authorizationChanged() }
        locationAccess = location.access
        // After launch, not during it: the app object and the signed-in session exist by then.
        Task { [weak self] in await self?.launch() }
    }

    // MARK: Screen

    /// Called when the record tab is opened: a saved recording's summary makes way for a new one.
    func prepareRecordScreen() {
        if recording.mode == .saved, !uploading { reset() }
    }

    func screenAppeared() {
        screenVisible = true
        // "Allow Once" ends with the app: a recording restored after that counts time but gets no points.
        if recording.mode == .recording, locationAccess == .notDetermined { location.requestAuthorization() }
        warmUpGps()
    }

    func screenDisappeared() {
        screenVisible = false
        if recording.mode == .idle || recording.mode == .saved || recording.mode == .error {
            location.stop()
            gpsFix = nil
        }
    }

    func setSport(_ value: String) {
        if recording.mode == .idle { sport = value }
    }

    func setTitle(_ value: String) {
        if !uploading { title = String(value.prefix(200)) }
    }

    func consumeSavedActivity() {
        savedActivityId = nil
    }

    // MARK: Recording

    /// Starts recording, first asking for location access if it was never asked for. Without precise access
    /// the screen explains why and links to Settings instead.
    func start() {
        switch locationAccess {
        case .notDetermined:
            startWhenAuthorized = true
            location.requestAuthorization()
        case .denied, .reducedAccuracy:
            break
        case .granted:
            beginRecording()
        }
    }

    func pause() {
        guard recording.mode == .recording else { return }
        machine.pause()
        publish()
        location.stop()
        updateLive("paused", failure: "Could not pause live tracking")
    }

    /// Goes on with a paused recording. One restored after "Allow Once" has ended asks for location access again.
    func resume() {
        guard recording.mode == .paused else { return }
        if locationAccess == .notDetermined {
            startWhenAuthorized = true
            location.requestAuthorization()
        }
        guard locationAccess == .granted else { return }
        machine.resume()
        publish()
        location.start(sport: recording.sport, background: true)
        updateLive("recording", failure: "Could not resume live tracking")
    }

    /// Stops the clock and opens the review, with a title from the sport and the time of day.
    func finish() {
        guard let snapshot = machine.beginSaving() else { return }
        title = defaultWorkoutTitle(sport: snapshot.sport, startedAt: snapshot.startedAt ?? Date())
        uploading = false
        savedActivityId = nil
        publish()
        stopRecordingServices()
        updateLive("ended", failure: "Could not end live tracking", state: snapshot)
    }

    /// Throws the recording away, live activity included.
    func discard() {
        Task { [live] in
            do {
                try await live.discard()
            } catch {
                logFailure("Could not discard live tracking", error, logger: RecordingLog.logger)
            }
        }
        stopRecordingServices()
        reset()
    }

    /// Back to a new recording: after a save, or to dismiss an error.
    func reset() {
        uploading = false
        title = ""
        savedActivityId = nil
        machine.reset()
        publish()
        warmUpGps()
    }

    /// Shares a link to the live activity through the system share sheet. The link is made only now, when
    /// the athlete asks for one.
    func shareLive() {
        Task { [live] in
            do {
                guard let url = try await live.shareURL() else { return }
                RecordShareSheet.present(url)
            } catch {
                logFailure("Could not share live tracking", error, logger: RecordingLog.logger)
            }
        }
    }

    // MARK: Saving

    /// Writes the GPX, queues it before any network request (so it cannot be lost offline), then tries to
    /// upload it at once. Once the server has made the activity, the record screen opens it; otherwise it
    /// stays queued and uploads when the server is reachable.
    func saveReview() {
        guard recording.mode == .saving, !uploading else { return }
        let snapshot = recording
        let activityTitle = title
        uploading = true
        Task { await save(snapshot, title: activityTitle) }
    }

    private func save(_ snapshot: RecordingState, title activityTitle: String) async {
        do {
            guard let accountKey = AppModel.shared.settings.accountKey else {
                throw KondisError("Sign in before saving an activity")
            }
            let startedAt = snapshot.startedAt ?? Date()
            let fileName = uploadQueue.fileName(startedAt: startedAt)
            let destination = uploadQueue.fileURL(fileName)
            // A long track takes a moment to write; keep it off the main thread.
            _ = try await Task.detached {
                try GpxWriter.write(to: destination, recording: snapshot, sport: snapshot.sport, title: activityTitle)
            }.value
            let queued = QueuedRecording(
                localActivityId: QueuedRecording.localActivityId(of: snapshot),
                accountKey: accountKey,
                gpxFileName: fileName,
                title: activityTitle,
                sport: snapshot.sport,
                startedAt: KondisDate.string(from: startedAt),
                distanceMeters: snapshot.distanceMeters,
                elapsedSeconds: snapshot.elapsedSeconds
            )
            try await uploadQueue.enqueue(queued)
            machine.saved()
            publish()
            BackgroundSync.schedule()
            await refreshQueued()

            let remaining = await uploadQueue.sync(accountKey: accountKey, api: Self.api(of: accountKey))
            await refreshQueued()
            uploading = false
            if let id = await uploadQueue.uploadedActivityId(localActivityId: queued.localActivityId) {
                savedActivityId = id
            }
            if remaining { BackgroundSync.schedule() }
        } catch {
            uploading = false
            logFailure("Could not save the recorded activity", error, logger: RecordingLog.logger)
            let message = error is EmptyRecordingError
                ? tr("no_gps_trace")
                : tr("recording_save_failed", errorReason(error))
            machine.fail(message)
            publish()
        }
    }

    /// Uploads this account's queued recordings; see [RecordingSync].
    func syncQueued() async {
        guard let accountKey = AppModel.shared.settings.accountKey else { return }
        let remaining = await uploadQueue.sync(accountKey: accountKey, api: Self.api(of: accountKey))
        await refreshQueued()
        if remaining { BackgroundSync.schedule() }
    }

    /// Whether this account has a recording that still has to reach the server.
    func hasUnsent() async -> Bool {
        guard let accountKey = AppModel.shared.settings.accountKey else { return false }
        return await uploadQueue.hasUnsent(accountKey: accountKey)
    }

    func refreshQueued() async {
        guard let accountKey = AppModel.shared.settings.accountKey else {
            queuedRecordings = []
            return
        }
        queuedRecordings = await uploadQueue.queued(accountKey: accountKey)
    }

    #if DEBUG
        /// Leaves [count] finished recordings waiting, for UI tests (`-kondis-queue-recordings` launch argument).
        func queueForTesting(_ count: Int) async {
            guard let accountKey = AppModel.shared.settings.accountKey else { return }
            do {
                for minutes in 1 ... count {
                    let start = Date(timeIntervalSinceNow: Double(minutes) * -60)
                    let point = TrackPoint(latitude: 56, longitude: 18.5, recordedAt: start, accuracyMeters: 5)
                    let fileName = uploadQueue.fileName(startedAt: start)
                    try GpxWriter.write(
                        to: uploadQueue.fileURL(fileName),
                        recording: RecordingState(startedAt: start, points: [point]),
                        sport: "run"
                    )
                    try await uploadQueue.enqueue(QueuedRecording(
                        accountKey: accountKey,
                        gpxFileName: fileName,
                        title: "Waiting run \(minutes)",
                        sport: "run",
                        startedAt: KondisDate.string(from: start)
                    ))
                }
            } catch {
                logFailure("Could not queue recordings for a test", error, logger: RecordingLog.logger)
            }
            await refreshQueued()
        }
    #endif

    // MARK: Internals

    /// Picks up a recording the app was killed in the middle of, as the Android service restarts after
    /// process death: a running one keeps recording, a paused one waits, a finished one shows its review.
    private func launch() async {
        switch recording.mode {
        case .recording:
            if locationAccess == .granted { location.start(sport: recording.sport, background: true) }
            startTicker()
            continueLive("recording")
        case .paused:
            if locationAccess == .granted { location.keepBackgroundSession() }
            startTicker()
            continueLive("paused")
        case .saving:
            continueLive("ended")
            if title.isEmpty {
                title = defaultWorkoutTitle(sport: recording.sport, startedAt: recording.startedAt ?? Date())
            }
        case .idle, .saved, .error:
            break
        }
        publish()
        await refreshQueued()
    }

    private func beginRecording() {
        guard machine.start(sport: sport) else { return }
        publish()
        location.start(sport: sport, background: true)
        startTicker()
        startLive()
    }

    private func startLive() {
        guard let startedAt = recording.startedAt, let sessionId = recording.liveSessionId else { return }
        let sport = recording.sport
        Task { [live] in
            do {
                try await live.start(sport: sport, startedAt: startedAt, sessionId: sessionId)
            } catch {
                logFailure("Could not start live tracking", error, logger: RecordingLog.logger)
            }
        }
    }

    /// Goes on with a restored recording's live activity, and says where the recording stands in case that did not
    /// get through before the app was killed.
    private func continueLive(_ status: String) {
        guard recording.liveSessionId != nil else { return }
        startLive()
        updateLive(status, failure: "Could not continue live tracking")
    }

    /// Begins acquiring a fix while the record screen is open, before an activity starts.
    private func warmUpGps() {
        guard screenVisible, recording.mode == .idle, locationAccess == .granted else { return }
        location.start(sport: sport, background: false)
    }

    private func stopRecordingServices() {
        ticker?.cancel()
        ticker = nil
        location.end()
        gpsFix = nil
    }

    private func startTicker() {
        guard ticker == nil else { return }
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                self?.tick()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private func tick() {
        machine.tick()
        publish()
        guard recording.mode == .recording || recording.mode == .paused else { return }
        let snapshot = recording
        Task { [live] in
            // Asked every second: the tracker knows when the last sync ended, and how long to wait after a failure.
            guard await live.syncDue(snapshot) else { return }
            do {
                try await live.sync(snapshot)
            } catch {
                logFailure("Could not sync live tracking", error, logger: RecordingLog.logger)
            }
        }
    }

    private func receive(_ points: [TrackPoint]) {
        let now = Date()
        let fresh = points.filter { now.timeIntervalSince($0.recordedAt) <= Self.maxFixAge }
        guard let latest = fresh.last else { return }
        gpsFix = latest
        guard recording.mode == .recording else { return }
        for point in fresh { machine.addPoint(point) }
        publish()
    }

    private func authorizationChanged() {
        locationAccess = location.access
        switch locationAccess {
        case .granted:
            let pressed = startWhenAuthorized
            startWhenAuthorized = false
            if recording.mode == .recording {
                location.start(sport: recording.sport, background: true)
            } else if pressed {
                if recording.mode == .paused { resume() } else { beginRecording() }
            } else {
                warmUpGps()
            }
        case .denied, .reducedAccuracy:
            startWhenAuthorized = false
            // Access was taken away mid-recording: keep what was recorded, paused, so it can still be saved.
            if recording.mode == .recording { pause() }
            if recording.mode == .idle { location.stop() }
        case .notDetermined:
            break
        }
    }

    private func updateLive(_ status: String, failure: String, state: RecordingState? = nil) {
        let snapshot = state ?? recording
        Task { [live] in
            do {
                try await live.updateState(status, snapshot)
            } catch {
                logFailure(failure, error, logger: RecordingLog.logger)
            }
        }
    }

    private func publish() {
        recording = machine.state
        // Only on a change, so the views that read these are left alone every other second.
        if mode != recording.mode { mode = recording.mode }
        if route.count != recording.points.count { route.update(to: recording.points) }
        let disabled = UIApplication.shared.isIdleTimerDisabled
        let awake = screenLock.idleTimerDisabled(for: recording.mode, now: disabled)
        if disabled != awake { UIApplication.shared.isIdleTimerDisabled = awake }
    }
}

/// Uploads finished recordings saved while offline; `App/BackgroundSync.swift` calls it when the app
/// becomes active, when the network returns and from the background task.
enum RecordingSync {
    static func syncPending() async {
        await RecordingManager.shared.syncQueued()
    }
}

/// The system share sheet for a link that has to be fetched first, which a ShareLink cannot wait for.
enum RecordShareSheet {
    static func present(_ url: URL) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        guard var top = scene?.keyWindow?.rootViewController else { return }
        while let presented = top.presentedViewController { top = presented }
        let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let popover = controller.popoverPresentationController, let view = top.view {
            // iPad shows the sheet as a popover, which needs an anchor: the panel at the bottom.
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 80, width: 0, height: 0)
            popover.permittedArrowDirections = .down
        }
        top.present(controller, animated: true)
    }
}
