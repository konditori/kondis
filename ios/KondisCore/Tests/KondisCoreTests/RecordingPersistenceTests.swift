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
        clock.advance(RecordingMachine.pointCheckpointInterval)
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

    @Test func elapsedTimeKeepsRunningAcrossARestore() {
        let clock = RecordingTestClock()
        let store = RecordingMemoryPersistence()
        let first = RecordingMachine(store: store, now: { clock.now })
        first.start()
        clock.advance(30)
        first.pause()
        first.resume()
        clock.advance(20)

        // The app was killed; the clock kept running in the meantime.
        let restored = RecordingMachine(store: store, now: { clock.now })
        restored.tick()
        #expect(restored.state.mode == .recording)
        #expect(restored.state.elapsedSeconds == 50)
    }

    @Test func distanceIgnoresJitterTeleportsAndInaccurateFixes() {
        let machine = RecordingMachine(store: RecordingMemoryPersistence())
        machine.start()
        machine.addPoint(point(57.7))
        machine.addPoint(point(57.700005)) // 0.56 m: jitter, kept but adds no distance
        machine.addPoint(point(57.7001)) // about 10.6 m
        machine.addPoint(point(57.71)) // about 1.1 km: a teleport
        machine.addPoint(point(57.7102, accuracy: 51)) // too inaccurate to keep

        #expect(machine.state.points.count == 4)
        #expect(abs(machine.state.distanceMeters - 10.56) < 0.2)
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
            sport: "hike"
        )
        store.save(state, activeSince: nil, elapsedBeforeActive: 42)
        await store.flush()

        let restored = RecordingStore(file: JSONFileStore(url: url)).load()

        #expect(restored?.state.mode == .paused)
        #expect(restored?.state.sport == "hike")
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
        #expect(restored.state.points.count == 1)
        #expect(restored.activeSince == Date(timeIntervalSince1970: 1_786_600_800))
    }
}
