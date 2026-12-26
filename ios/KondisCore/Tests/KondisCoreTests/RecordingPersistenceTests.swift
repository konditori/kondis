import Foundation
import Testing
@testable import KondisCore

/// A clock the tests move by hand.
final class RecordingTestClock: @unchecked Sendable {
    var now = Date(timeIntervalSince1970: 1_786_600_800)
    func advance(_ seconds: TimeInterval) { now += seconds }
}

final class RecordingMemoryPersistence: RecordingPersistence {
    private(set) var stored: RestoredRecording?
    private(set) var saves = 0

    func load() -> RestoredRecording? { stored }

    func save(_ state: RecordingState, activeSince: Date?, elapsedBeforeActive: Int64) {
        saves += 1
        stored = RestoredRecording(state: state, activeSince: activeSince, elapsedBeforeActive: elapsedBeforeActive)
    }

    func clear() { stored = nil }
}

struct RecordingPersistenceTests {
    private func point(_ latitude: Double, at date: Date = Date(), accuracy: Float = 3) -> TrackPoint {
        TrackPoint(latitude: latitude, longitude: 11.9, recordedAt: date, accuracyMeters: accuracy)
    }

    @Test func activeRecordingSurvivesManagerRecreation() {
        let store = RecordingMemoryPersistence()
        let first = RecordingMachine(store: store)
        #expect(first.start())
        first.addPoint(point(57.7))
        first.pause()

        let restored = RecordingMachine(store: store).state

        #expect(restored.mode == .paused)
        #expect(restored.points.count == 1)
        #expect(restored.points.first?.latitude == 57.7)
    }

    @Test func pointsAreCheckpointedEveryFewSecondsNotOnEveryFix() {
        let store = RecordingMemoryPersistence()
        let machine = RecordingMachine(store: store)
        machine.start()
        let savesAfterStart = store.saves
        for second in 0 ..< 5 {
            machine.addPoint(point(57.7 + Double(second) * 0.00003))
        }

        // Starting just wrote a checkpoint, so fixes inside the interval add none.
        #expect(store.saves == savesAfterStart)
        machine.pause()
        #expect(store.stored?.state.points.count == 5)
    }

    @Test func checkpointsAgainOnceTheIntervalHasPassed() {
        let clock = RecordingTestClock()
        let store = RecordingMemoryPersistence()
        let machine = RecordingMachine(store: store, now: { clock.now })
        machine.start()
        let savesAfterStart = store.saves
        clock.advance(RecordingMachine.checkpointInterval)
        machine.addPoint(point(57.7, at: clock.now))
        #expect(store.saves == savesAfterStart + 1)
    }

    @Test func elapsedTimeStopsWhilePaused() {
        let clock = RecordingTestClock()
        let machine = RecordingMachine(store: RecordingMemoryPersistence(), now: { clock.now })
        machine.start(sport: "ride")
        clock.advance(65.4)
        machine.tick()
        #expect(machine.state.elapsedSeconds == 65)
        machine.pause()
        clock.advance(600)
        machine.tick()
        #expect(machine.state.elapsedSeconds == 65)
        machine.resume()
        clock.advance(10)
        machine.tick()
        #expect(machine.state.elapsedSeconds == 75)
        #expect(machine.state.sport == "ride")
    }

    @Test func theTimeTheAppWasClosedDoesNotCount() {
        let clock = RecordingTestClock()
        let store = RecordingMemoryPersistence()
        let first = RecordingMachine(store: store, now: { clock.now })
        first.start()
        clock.advance(30)
        first.pause()
        first.resume()
        // Standing still: the time is kept without new points.
        clock.advance(20)
        first.tick()

        // The app was killed, and opened again an hour later.
        clock.advance(3600)
        let restored = RecordingMachine(store: store, now: { clock.now })
        #expect(restored.state.mode == .recording)
        restored.tick()
        #expect(restored.state.elapsedSeconds == 50)
        clock.advance(5)
        restored.tick()
        #expect(restored.state.elapsedSeconds == 55)
    }

    @Test func distanceIgnoresJitterTeleportsAndInaccurateFixes() {
        let machine = RecordingMachine(store: RecordingMemoryPersistence())
        machine.start()
        machine.addPoint(point(57.7))
        machine.addPoint(point(57.700005)) // 0.56 m: jitter, kept but adds no distance yet
        machine.addPoint(point(57.7001)) // about 11.1 m from the start
        machine.addPoint(point(57.71)) // about 1.1 km: a teleport
        machine.addPoint(point(57.7102, accuracy: 51)) // too inaccurate to keep

        #expect(machine.state.points.count == 4)
        #expect(abs(machine.state.distanceMeters - 11.12) < 0.2)
    }

    @Test func aWalkCountsInFullThoughEachStepIsShorterThanTheJitterLimit() {
        let machine = RecordingMachine(store: RecordingMemoryPersistence())
        machine.start()
        for second in 0 ... 100 {
            machine.addPoint(point(57.7 + Double(second) * 1.2 / 111_195))
        }
        #expect(abs(machine.state.distanceMeters - 120) < 1.5)
    }

    @Test func standingStillAddsNothing() {
        let machine = RecordingMachine(store: RecordingMemoryPersistence())
        machine.start()
        for second in 0 ..< 100 {
            machine.addPoint(point(second.isMultiple(of: 2) ? 57.7 : 57.7 + 1.2 / 111_195))
        }
        #expect(machine.state.distanceMeters == 0)
    }

    @Test func pointsOnlyCountWhileRecording() {
        let machine = RecordingMachine(store: RecordingMemoryPersistence())
        machine.addPoint(point(57.7))
        #expect(machine.state.points.isEmpty)
        machine.start()
        machine.pause()
        machine.addPoint(point(57.7))
        #expect(machine.state.points.isEmpty)
    }

    @Test func transitionsFollowTheAndroidStateMachine() {
        let store = RecordingMemoryPersistence()
        let machine = RecordingMachine(store: store)
        #expect(machine.beginSaving() == nil)
        machine.resume()
        #expect(machine.state.mode == .idle)
        #expect(machine.start())
        #expect(!machine.start())
        let snapshot = machine.beginSaving()
        #expect(snapshot?.mode == .saving)
        machine.saved()
        #expect(machine.state.mode == .saved)
        #expect(store.stored == nil)
        // A saved recording makes way for a new one.
        #expect(machine.start())
        machine.fail("No GPS")
        #expect(machine.state.mode == .error)
        #expect(machine.state.errorMessage == "No GPS")
        #expect(store.stored?.state.mode == .error)
        #expect(!machine.start())
        machine.reset()
        #expect(machine.state == RecordingState())
        #expect(store.stored == nil)
    }

    private func recordingWithAPoint(in store: RecordingMemoryPersistence) -> RecordingMachine {
        let machine = RecordingMachine(store: store)
        machine.start()
        machine.addPoint(point(57.7))
        return machine
    }

    @Test func aFailedSaveKeepsTheRecordingInItsReview() {
        let store = RecordingMemoryPersistence()
        let machine = recordingWithAPoint(in: store)
        machine.beginSaving()

        machine.fail("Disk full")

        for state in [machine.state, RecordingMachine(store: store).state] {
            #expect(state.mode == .saving)
            #expect(state.errorMessage == "Disk full")
            #expect(state.points.count == 1)
        }
    }

    @Test func aFailureWhileRecordingPausesAndResumingClearsTheMessage() {
        let machine = recordingWithAPoint(in: RecordingMemoryPersistence())
        machine.fail("No location")
        #expect(machine.state.mode == .paused)
        #expect(machine.state.errorMessage == "No location")
        machine.resume()
        #expect(machine.state.mode == .recording)
        #expect(machine.state.errorMessage == nil)
        machine.fail("No location")
        #expect(machine.beginSaving()?.errorMessage == nil)
    }

    @Test func aFailureAfterTheSaveLeavesTheRecordingSaved() {
        let store = RecordingMemoryPersistence()
        let machine = recordingWithAPoint(in: store)
        machine.beginSaving()
        machine.saved()
        machine.fail("Closed")
        #expect(machine.state.mode == .saved)
        #expect(store.stored == nil)
    }

    @Test func aRecordingAnEarlierVersionEndedWithAnErrorOpensInItsReview() {
        let store = RecordingMemoryPersistence()
        var state = recordingWithAPoint(in: store).state
        state.mode = .error
        store.save(state, activeSince: nil, elapsedBeforeActive: 0)

        #expect(RecordingMachine(store: store).state.mode == .saving)
    }
}

struct RecordingStoreTests {
    private func temporaryStore() -> (RecordingStore, URL) {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString).appendingPathComponent("active.json")
        return (RecordingStore(file: JSONFileStore(url: url)), url)
    }

    @Test func checkpointRoundTripsThroughTheFile() async {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let startedAt = Date(timeIntervalSince1970: 1_786_600_800.123)
        let state = RecordingState(
            mode: .paused,
            startedAt: startedAt,
            elapsedSeconds: 42,
            distanceMeters: 123.5,
            points: [TrackPoint(latitude: 57.7, longitude: 11.9, altitude: 12, recordedAt: startedAt, accuracyMeters: 4)],
            sport: "hike",
            liveSessionId: "live-session"
        )
        store.save(state, activeSince: nil, elapsedBeforeActive: 42)
        await store.flush()

        let restored = RecordingStore(file: JSONFileStore(url: url)).load()

        #expect(restored?.state.mode == .paused)
        #expect(restored?.state.sport == "hike")
        #expect(restored?.state.liveSessionId == "live-session")
        #expect(restored?.state.points.first?.altitude == 12)
        #expect(abs((restored?.state.startedAt?.timeIntervalSince1970 ?? 0) - startedAt.timeIntervalSince1970) < 0.001)
        #expect(restored?.elapsedBeforeActive == 42)
        #expect(restored?.activeSince == nil)
    }

    @Test func savedAndIdleCheckpointsAreNotRestored() async {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        store.save(RecordingState(mode: .saved), activeSince: nil, elapsedBeforeActive: 0)
        await store.flush()
        #expect(store.load() == nil)
    }

    @Test func clearWinsOverAnEarlierSave() async {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        store.save(RecordingState(mode: .recording), activeSince: Date(), elapsedBeforeActive: 0)
        store.clear()
        await store.flush()
        #expect(store.load() == nil)
        #expect(!FileManager.default.fileExists(atPath: url.path))
    }

    private let start = Date(timeIntervalSince1970: 1_786_600_800.123)

    private func recording(_ count: Int, startedAt: Date? = nil) -> RecordingState {
        let startedAt = startedAt ?? start
        let points = (0 ..< count).map { (index: Int) -> TrackPoint in
            let step = Double(index)
            return TrackPoint(
                latitude: 57.7 + step / 30000,
                longitude: 11.9 - step / 70000,
                altitude: index % 3 == 0 ? nil : 12 + step / 7,
                recordedAt: startedAt.addingTimeInterval(step * 1.0007),
                accuracyMeters: 3 + Float(index % 10) / 3
            )
        }
        return RecordingState(mode: .recording, startedAt: startedAt, elapsedSeconds: Int64(count), points: points)
    }

    private func save(_ state: RecordingState, in store: RecordingStore) async {
        store.save(state, activeSince: state.startedAt, elapsedBeforeActive: 0)
        await store.flush()
    }

    private func files(at url: URL) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: url.deletingLastPathComponent().path)) ?? []).sorted()
    }

    private func pointsFile(at url: URL) throws -> URL {
        let name = try #require(files(at: url).first { $0.hasSuffix(".csv") })
        return url.deletingLastPathComponent().appendingPathComponent(name)
    }

    /// What a new launch of the app reads, and the failures it reports.
    private func relaunched(_ url: URL) -> (store: RecordingStore, restored: RestoredRecording?, failures: Int) {
        let failures = LockedCount()
        let store = RecordingStore(file: JSONFileStore(url: url), onFailure: { _ in failures.increment() })
        let restored = store.load()
        return (store, restored, failures.value)
    }

    @Test func aCheckpointOnlyWritesTheNewPoints() async throws {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        await save(recording(0), in: store)
        #expect(files(at: url) == ["active.json"])
        #expect(relaunched(url).restored?.state == recording(0).restorable)
        await save(recording(100), in: store)
        let points = try pointsFile(at: url)
        let before = try Data(contentsOf: points)
        // Marks the part that is there already, to see that it is left alone.
        var marked = before
        marked[0] = UInt8(ascii: "4")
        try marked.write(to: points)

        await save(recording(110), in: store)

        let after = try Data(contentsOf: points)
        #expect(after.prefix(marked.count) == marked)
        #expect(after.split(separator: UInt8(ascii: "\n")).count == 110)
        #expect(files(at: url).count == 2)
        // The small file has no points in it.
        #expect(try Data(contentsOf: url).count < 600)
    }

    @Test func pointsComeBackExactlyAsRecorded() async {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        for count in [1, 2, 50, 51, 400] { await save(recording(count), in: store) }
        let first = relaunched(url)
        #expect(first.failures == 0)
        #expect(first.restored?.state.points == recording(400).points)

        // The next launch carries on in the same file.
        guard var state = first.restored?.state else { return }
        state.points = recording(425).points
        await save(state, in: first.store)
        #expect(relaunched(url).restored?.state.points == recording(425).points)
        #expect(files(at: url).count == 2)
    }

    @Test func aSkippedSaveLosesNoPoints() async {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        for count in 1 ... 300 {
            store.save(recording(count), activeSince: start, elapsedBeforeActive: 0)
        }
        await store.flush()
        #expect(relaunched(url).restored?.state.points == recording(300).points)
    }

    @Test func aRecordingOfTheOldFormatGoesOn() async throws {
        let (_, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        // Written by the app before points had a file of their own.
        let json = """
        {"activeSince":"2026-08-13T06:00:00.000Z","distanceMeters":12.5,"elapsedBeforeActive":3,"elapsedSeconds":5,
        "mode":"Recording","points":[{"accuracyMeters":3,"altitude":12,"latitude":57.7,"longitude":11.9,
        "recordedAt":"2026-08-13T06:00:01.500Z"},{"accuracyMeters":4.5,"latitude":57.70004,"longitude":11.9,
        "recordedAt":"2026-08-13T06:00:02.500Z"}],"sport":"hike","startedAt":"2026-08-13T06:00:00.000Z"}
        """
        try Data(json.utf8).write(to: url)

        let updated = relaunched(url)
        var state = try #require(updated.restored?.state)
        #expect(state.points.map(\.latitude) == [57.7, 57.70004])
        #expect(state.points.map(\.altitude) == [12, nil])
        #expect(state.sport == "hike")
        // Reading alone changes nothing on disk.
        #expect(try Data(contentsOf: url) == Data(json.utf8))
        state.points.append(TrackPoint(latitude: 57.70008, longitude: 11.9, recordedAt: start, accuracyMeters: 3))
        updated.store.save(state, activeSince: updated.restored?.activeSince, elapsedBeforeActive: 3)
        await updated.store.flush()

        let restored = relaunched(url).restored
        #expect(restored?.state == state)
        #expect(restored?.activeSince == updated.restored?.activeSince)
        #expect(restored?.elapsedBeforeActive == 3)
    }

    @Test func aCrashBetweenTheTwoFilesLeavesThePreviousCheckpoint() async throws {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        await save(recording(20), in: store)
        let checkpoint = try Data(contentsOf: url)
        await save(recording(30), in: store)
        try checkpoint.write(to: url)
        // And the last line is torn.
        let points = try pointsFile(at: url)
        try Data(contentsOf: points).dropLast(9).write(to: points)

        let restarted = relaunched(url)
        #expect(restarted.failures == 0)
        #expect(restarted.restored?.state.points == recording(20).points)
        await save(recording(25), in: restarted.store)
        #expect(relaunched(url).restored?.state.points == recording(25).points)
    }

    @Test func damagedPointsCostOnlyThemselves() async throws {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        await save(recording(20), in: store)
        let points = try pointsFile(at: url)
        var lines = try String(decoding: Data(contentsOf: points), as: UTF8.self).split(separator: "\n").map(String.init)
        lines[4] = String(repeating: "\0", count: lines[4].count)
        lines.removeLast()
        try Data(lines.map { $0 + "\n" }.joined().utf8).write(to: points)

        let restarted = relaunched(url)
        var expected = recording(19).points
        expected.remove(at: 4)
        #expect(restarted.failures == 1)
        #expect(restarted.restored?.state.points == expected)
        // The next checkpoint is whole again, in a file of its own.
        var state = try #require(restarted.restored?.state)
        state.points = expected
        await save(state, in: restarted.store)
        #expect(relaunched(url).failures == 0)
        #expect(relaunched(url).restored?.state.points == expected)
        #expect(files(at: url).count == 2)
        #expect(try pointsFile(at: url) != points)
    }

    @Test func aLostPointsFileIsWrittenAgain() async throws {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        await save(recording(20), in: store)
        try FileManager.default.removeItem(at: pointsFile(at: url))
        await save(recording(21), in: store)
        #expect(relaunched(url).restored?.state.points == recording(21).points)
    }

    @Test func aFailedCheckpointKeepsThePreviousOneAndTheNextOneCatchesUp() async throws {
        let (store, url) = temporaryStore()
        let directory = url.deletingLastPathComponent()
        defer { try? FileManager.default.removeItem(at: directory) }
        await save(recording(20), in: store)
        let checkpoint = try Data(contentsOf: url)
        // A directory in its place makes writing the small file fail, after the points were added.
        try FileManager.default.removeItem(at: url)
        try FileManager.default.createDirectory(at: url.appendingPathComponent("x"), withIntermediateDirectories: true)
        await save(recording(30), in: store)
        // A recording that starts now fails too, and leaves nothing behind.
        await save(recording(5, startedAt: start.addingTimeInterval(900)), in: store)
        #expect(files(at: url).count == 2)
        try FileManager.default.removeItem(at: url)
        try checkpoint.write(to: url)
        #expect(relaunched(url).restored?.state.points == recording(20).points)

        await save(recording(40), in: store)
        #expect(relaunched(url).restored?.state.points == recording(40).points)
    }

    @Test func aNewRecordingNeverContinuesTheOldOne() async throws {
        let (store, url) = temporaryStore()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        await save(recording(20), in: store)
        let old = try pointsFile(at: url)
        let next = recording(30, startedAt: start.addingTimeInterval(900))
        // The clear is skipped, as the save right after it replaces it.
        store.clear()
        await save(next, in: store)
        #expect(relaunched(url).restored?.state.points == next.points)
        #expect(try pointsFile(at: url) != old)
        #expect(files(at: url).count == 2)

        store.clear()
        await store.flush()
        #expect(files(at: url).isEmpty)
        #expect(relaunched(url).restored == nil)
        await save(recording(3), in: store)
        #expect(relaunched(url).restored?.state.points == recording(3).points)
    }

    @Test func readsTheAndroidCheckpointFormat() throws {
        let json = """
        {"mode":"Recording","startedAt":"2026-08-13T06:00:00Z","elapsedSeconds":5,"distanceMeters":12.5,
        "points":[{"latitude":57.7,"longitude":11.9,"altitude":null,"recordedAt":"2026-08-13T06:00:01.500Z",
        "accuracyMeters":3.0}],"errorMessage":null,"activeSince":"2026-08-13T06:00:00Z","elapsedBeforeActive":0}
        """
        let stored = try KondisJSON.decoder().decode(StoredRecording.self, from: Data(json.utf8))
        let restored = try #require(stored.restored())
        #expect(restored.state.mode == .recording)
        #expect(restored.state.sport == "run")
        #expect(restored.state.liveSessionId == nil)
        #expect(restored.state.points.count == 1)
        #expect(restored.activeSince == Date(timeIntervalSince1970: 1_786_600_800))
    }
}

private extension RecordingState {
    /// The state as a checkpoint gives it back, with its start in whole milliseconds.
    var restorable: RecordingState {
        var copy = self
        copy.startedAt = startedAt.map(KondisDate.string(from:)).flatMap(KondisDate.parse)
        return copy
    }
}

private final class LockedCount: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.withLock { count } }
    func increment() { lock.withLock { count += 1 } }
}
