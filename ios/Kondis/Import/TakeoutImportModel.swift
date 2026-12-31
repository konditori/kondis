import Foundation
import KondisCore
import Observation
import UIKit

/// A takeout import screen's state: the import on show, the upload of its archive from this device, and the
/// server's progress after that. Each source has one instance, which outlives the screen, so an upload goes on while
/// the user looks elsewhere in the app and the screen finds it again when it reopens.
@Observable
final class TakeoutImportModel {
    static let strava = TakeoutImportModel(source: .strava)
    static let kondis = TakeoutImportModel(source: .kondis)

    /// The instance for [source].
    static func shared(_ source: TakeoutSource) -> TakeoutImportModel {
        switch source {
        case .strava: strava
        case .kondis: kondis
        }
    }

    /// Stops the uploads of an account whose session ended, and forgets its imports, so that they do not show for
    /// the next one.
    static func forgetAccount() {
        for model in [strava, kondis] {
            model.uploadTask?.cancel()
            model.uploadTask = nil
            model.show(nil)
            model.failure = nil
            model.wrongFileName = nil
            model.tooLargeLimit = nil
            model.sizeLimit = nil
            model.canResume = false
            model.loading = true
        }
    }

    /// The endpoints this screen's imports belong to.
    let source: TakeoutSource
    private(set) var loading = true
    /// The import on show; nil before a file is picked.
    private(set) var item: TakeoutImport?
    /// The largest archive the server takes, when it says.
    private(set) var sizeLimit: Int64?
    /// Creating the import for a picked file.
    private(set) var starting = false
    /// This device is sending the archive now.
    private(set) var uploading = false
    /// A chunk failed to arrive and is about to go again.
    private(set) var retrying = false
    private(set) var stopping = false
    /// Bytes of the archive sent so far, counting the chunk on its way.
    private(set) var sentBytes: Int64 = 0
    private(set) var bytesPerSecond: Double?
    private(set) var secondsLeft: TimeInterval?
    /// The overall percent, which never moves backwards while one import is on show.
    private(set) var percent = 0
    /// The interrupted upload can go on from the file it started with, without picking it again.
    private(set) var canResume = false
    /// The name of the file the interrupted upload started with, after the user picked another.
    private(set) var wrongFileName: String?
    /// The server's limit, after the user picked a larger file.
    private(set) var tooLargeLimit: Int64?
    var failure: ActionError?
    /// The screen is on show and the app in front: only then does it check on the server.
    var visible = false

    @ObservationIgnored private let store: TakeoutResumeStore
    @ObservationIgnored private let background: TakeoutBackgroundHold
    @ObservationIgnored private var uploadTask: Task<Void, Never>?
    /// Counts upload runs, so a stopped run that ends late leaves a newer one alone.
    @ObservationIgnored private var uploadRun = 0
    /// Whether the screen was kept on before the upload kept it on, to put back afterwards.
    @ObservationIgnored private var idleTimerBefore: Bool?
    @ObservationIgnored private var speedometer = TakeoutSpeedometer()
    @ObservationIgnored private var pollDelay: TimeInterval?

    private init(source: TakeoutSource) {
        self.source = source
        store = TakeoutResumeStore(source: source)
        background = TakeoutBackgroundHold(name: "\(source.logName) upload")
    }

    var progress: TakeoutProgress? { item.map { TakeoutProgress($0, sentBytes: sentBytes) } }

    /// Seconds since the import began, up to [now], or up to its end once it finished.
    func elapsed(at now: Date) -> TimeInterval? {
        guard let item, let created = KondisDate.parse(item.createdAt) else { return nil }
        let end = item.status.isFinished ? KondisDate.parse(item.updatedAt) ?? now : now
        return max(0, end.timeIntervalSince(created))
    }

    // MARK: Loading and following

    /// Shows the account's newest import if it still runs or just finished. While this device uploads, the
    /// upload's own state stays.
    func load(app: AppModel) async {
        guard !uploading, !starting else {
            loading = false
            return
        }
        loading = true
        do {
            let api = try await app.api()
            // Asked each time: it may have changed, or be another server's.
            if let limits = try? await api.uploadCapabilities() { sizeLimit = limits.takeoutArchiveBytes }
            let imports = try await api.takeoutImports(source).imports
            if !uploading, !starting {
                show(takeoutImportToShow(imports, now: Date()))
                refreshResume(app: app)
            }
        } catch {
            logFailure("Could not load \(source.logName) imports", error)
            if !isCancellation(error) { failure = error.toActionError("error_generic") }
        }
        loading = false
    }

    /// Checks on a running import every 1–5 seconds while the screen is on show, until it finishes. Runs until the
    /// calling task is cancelled.
    func follow(app: AppModel) async {
        while !Task.isCancelled {
            if visible, !uploading, let current = item, !current.status.isFinished, current.status != .receiving {
                do {
                    let fresh = try await app.api().takeoutImport(source, id: current.importId)
                    let changed = fresh != item
                    if item?.importId == fresh.importId { show(fresh) }
                    pollDelay = takeoutPollDelay(after: pollDelay, changed: changed)
                } catch {
                    logFailure("Could not check the \(source.logName) import", error)
                    pollDelay = 5
                }
            } else {
                pollDelay = nil
            }
            try? await Task.sleep(for: .seconds(pollDelay ?? 1))
        }
    }

    // MARK: Uploading

    /// Starts an import of the picked file, or continues the interrupted one when it is the same file.
    func pick(_ result: Result<URL, Error>, app: AppModel) async {
        failure = nil
        wrongFileName = nil
        tooLargeLimit = nil
        let url: URL
        switch result {
        case let .success(picked): url = picked
        case let .failure(error):
            logFailure("Could not pick the \(source.logName)", error)
            failure = error.toActionError("strava_import_failed")
            return
        }
        let file: TakeoutFile
        do {
            file = try TakeoutFile(url: url)
        } catch {
            logFailure("Could not open the \(source.logName)", error)
            failure = error.toActionError("strava_import_failed")
            return
        }

        if let item, item.status == .receiving, let archive = item.archive {
            guard takeoutFileMatches(archive, name: file.name, size: file.size) else {
                wrongFileName = archive.name
                file.close()
                return
            }
            startUpload(item, file: file, app: app)
            return
        }

        if let sizeLimit, file.size > sizeLimit {
            tooLargeLimit = sizeLimit
            file.close()
            return
        }
        starting = true
        do {
            let created = try await app.api().createTakeoutImport(source, name: file.name, size: file.size)
            starting = false
            startUpload(created, file: file, app: app)
        } catch {
            starting = false
            file.close()
            logFailure("Could not start the \(source.logName) import", error)
            if isHTTPStatus(error, [413]), let sizeLimit {
                tooLargeLimit = sizeLimit
            } else if !isCancellation(error) {
                failure = error.toActionError("strava_import_failed")
            }
        }
    }

    /// Continues the interrupted upload from the file it started with. When that file cannot be opened any more,
    /// the screen asks for it instead.
    func resume(app: AppModel) {
        failure = nil
        wrongFileName = nil
        guard let item, let record = store.load(), record.resumes(item, accountKey: app.settings.accountKey) else {
            canResume = false
            return
        }
        do {
            let file = try TakeoutFile(bookmark: record.bookmark)
            guard file.size == record.size else {
                file.close()
                canResume = false
                wrongFileName = record.name
                return
            }
            startUpload(item, file: file, app: app)
        } catch {
            logFailure("Could not open the \(source.logName) again", error)
            canResume = false
        }
    }

    /// Stops the import at whatever stage it is. Activities already imported stay.
    func stop(app: AppModel) async {
        guard let current = item, !stopping else { return }
        stopping = true
        uploadTask?.cancel()
        uploadTask = nil
        do {
            let api = try await app.api()
            try await api.cancelTakeoutImport(source, id: current.importId)
            let stopped = try await api.takeoutImport(source, id: current.importId)
            if item?.importId == stopped.importId { show(stopped) }
            store.save(nil)
            canResume = false
            wrongFileName = nil
        } catch {
            logFailure("Could not stop the \(source.logName) import", error)
            if !isCancellation(error) { failure = error.toActionError("error_generic") }
            // The upload stopped all the same, so it can be taken up again.
            refreshResume(app: app)
        }
        stopping = false
    }

    /// Back to picking a file, after an import finished.
    func importAnother() {
        guard !uploading else { return }
        show(nil)
        failure = nil
        wrongFileName = nil
        tooLargeLimit = nil
        canResume = false
    }

    private func startUpload(_ start: TakeoutImport, file: TakeoutFile, app: AppModel) {
        if let archive = start.archive, let bookmark = file.bookmark() {
            store.save(TakeoutResumeRecord(
                importId: start.importId,
                name: archive.name,
                size: archive.size,
                bookmark: bookmark,
                accountKey: app.settings.accountKey
            ))
        }
        failure = nil
        wrongFileName = nil
        canResume = false
        show(start)
        uploadTask?.cancel()
        uploadRun += 1
        let run = uploadRun
        uploadTask = Task { await self.runUpload(start, file: file, app: app, run: run) }
    }

    private func runUpload(_ start: TakeoutImport, file: TakeoutFile, app: AppModel, run: Int) async {
        uploading = true
        retrying = false
        speedometer.reset()
        // The screen stays on and a brief switch to another app does not stop the chunk on its way.
        if idleTimerBefore == nil { idleTimerBefore = UIApplication.shared.isIdleTimerDisabled }
        UIApplication.shared.isIdleTimerDisabled = true
        background.renew()

        let reader = file.reader
        let uploader = TakeoutUploader(source: source, api: { try await TakeoutUpload.api(app) })
        var failed = false
        do {
            let result = try await uploader.upload(start, read: { range in try reader.read(range) }) { [weak self] event in
                await self?.handle(event)
            }
            if item?.importId == result.importId { show(result) }
            store.save(nil)
        } catch {
            if !isCancellation(error) {
                logFailure("Could not upload the \(source.logName)", error)
                if let block = error as? TakeoutFirewallBlock {
                    failure = ActionError(
                        key: "takeout_blocked",
                        reason: block.ray.map { "Cloudflare Ray ID \($0)" },
                        arguments: [source.serverPath]
                    )
                } else {
                    failure = error.toActionError("strava_import_failed")
                }
                failed = true
            }
        }

        file.close()
        guard run == uploadRun else { return }
        background.end()
        UIApplication.shared.isIdleTimerDisabled = idleTimerBefore ?? false
        idleTimerBefore = nil
        uploading = false
        retrying = false
        bytesPerSecond = nil
        secondsLeft = nil
        if failed { refreshResume(app: app) }
    }

    private func handle(_ event: TakeoutUploadEvent) {
        guard uploading else { return }
        switch event {
        case let .updated(updated):
            retrying = false
            // A fresh extension for each chunk: the last one may have been used up by a switch to another app.
            background.renew()
            if item?.importId == updated.importId { show(updated) }
        case let .sent(bytes):
            guard let size = item?.archive?.size else { return }
            sentBytes = max(sentBytes, min(bytes, size))
            refreshFigures()
        case .retrying:
            retrying = true
            speedometer.reset()
            bytesPerSecond = nil
            secondsLeft = nil
        }
    }

    // MARK: State

    private func show(_ new: TakeoutImport?) {
        if new?.importId != item?.importId {
            percent = 0
            sentBytes = 0
            speedometer.reset()
            bytesPerSecond = nil
            secondsLeft = nil
            pollDelay = nil
        }
        item = new
        if let received = new?.archive?.received { sentBytes = max(sentBytes, received) }
        refreshFigures()
    }

    private func refreshFigures() {
        guard let item else { return }
        percent = TakeoutProgress(item, sentBytes: sentBytes).percent(after: percent)
        guard uploading, !retrying, let size = item.archive?.size else { return }
        speedometer.record(bytes: sentBytes, at: ProcessInfo.processInfo.systemUptime)
        bytesPerSecond = speedometer.bytesPerSecond
        secondsLeft = speedometer.secondsLeft(remaining: size - sentBytes)
    }

    /// Whether the interrupted upload on show can go on from the saved file. A saved upload that is not the one on
    /// show was replaced or finished, and is forgotten.
    private func refreshResume(app: AppModel) {
        canResume = false
        guard let record = store.load() else { return }
        guard let item, record.resumes(item, accountKey: app.settings.accountKey) else {
            if item?.importId != record.importId || item?.status.isFinished == true { store.save(nil) }
            return
        }
        canResume = TakeoutFile.resolve(bookmark: record.bookmark) != nil
    }
}

/// The API for the upload's requests: the session's current credentials, with a transport that lets a chunk take
/// up to 15 minutes over a slow connection.
enum TakeoutUpload {
    private static let transport = URLSessionTransport(resourceTimeout: 900)

    static func api(_ app: AppModel) async throws -> KondisAPI {
        let api = try await app.api()
        return try KondisAPI(
            root: api.root,
            accessToken: api.accessToken,
            externalAccessToken: api.externalAccessToken,
            transport: transport
        )
    }
}

/// A picked takeout opened for reading, with access to it held until [close].
final class TakeoutFile {
    let url: URL
    let name: String
    let reader: TakeoutFileReader
    private var scoped: Bool

    var size: Int64 { reader.size }

    /// Opens a file the file picker returned. Its access is security scoped: it lasts until [close].
    init(url: URL) throws {
        let scoped = url.startAccessingSecurityScopedResource()
        let reader: TakeoutFileReader
        do {
            reader = try TakeoutFileReader(url: url)
        } catch {
            if scoped { url.stopAccessingSecurityScopedResource() }
            throw error
        }
        self.url = url
        self.reader = reader
        self.scoped = scoped
        name = url.lastPathComponent
    }

    /// Opens the file a [bookmark] saved earlier points at.
    convenience init(bookmark: Data) throws {
        guard let url = TakeoutFile.resolve(bookmark: bookmark) else { throw KondisError("The takeout file is no longer available") }
        try self.init(url: url)
    }

    /// A bookmark to open the file again after the app restarts, made while access to it is held.
    func bookmark() -> Data? {
        do {
            return try url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil)
        } catch {
            logFailure("Could not bookmark the takeout", error)
            return nil
        }
    }

    func close() {
        guard scoped else { return }
        url.stopAccessingSecurityScopedResource()
        scoped = false
    }

    static func resolve(bookmark: Data) -> URL? {
        var stale = false
        // A stale bookmark still resolves; the upload saves a fresh one when it starts.
        return try? URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
    }
}

/// Asks iOS for a little time to finish the request on its way when the app goes to the background.
final class TakeoutBackgroundHold {
    private let name: String
    private var task: UIBackgroundTaskIdentifier = .invalid

    init(name: String) {
        self.name = name
    }

    /// Starts a fresh extension and ends the previous one.
    func renew() {
        let previous = task
        task = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            self?.end()
        }
        if previous != .invalid { UIApplication.shared.endBackgroundTask(previous) }
    }

    func end() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}

/// The interrupted upload to continue, kept between launches, one for each source.
final class TakeoutResumeStore {
    private let defaults: UserDefaults
    private let key: String

    /// Strava keeps the key of the time when it was the only source, so an upload interrupted then still resumes.
    init(source: TakeoutSource, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        key = "\(source.rawValue)_takeout_upload"
    }

    func load() -> TakeoutResumeRecord? {
        guard let data = defaults.data(forKey: key) else { return nil }
        return try? KondisJSON.decoder().decode(TakeoutResumeRecord.self, from: data)
    }

    func save(_ record: TakeoutResumeRecord?) {
        if let record, let data = try? KondisJSON.encoder().encode(record) {
            defaults.set(data, forKey: key)
        } else {
            defaults.removeObject(forKey: key)
        }
    }
}

extension TakeoutSource {
    /// The source's name in log messages, such as "Strava takeout".
    var logName: String {
        switch self {
        case .strava: "Strava takeout"
        case .kondis: "Kondis takeout"
        }
    }
}
