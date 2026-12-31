import KondisCore
import Testing
@testable import Kondis

@MainActor
struct RecordingScreenLockTests {
    /// Whether the idle timer is off after each of [modes], starting from [disabled].
    private func states(after modes: [RecordingMode], startingWith disabled: Bool = false) -> [Bool] {
        var lock = RecordingScreenLock()
        var disabled = disabled
        return modes.map { mode in
            disabled = lock.idleTimerDisabled(for: mode, now: disabled)
            return disabled
        }
    }

    @Test func theScreenStaysOnOnlyWhileRecording() {
        let modes: [RecordingMode] = [.idle, .recording, .recording, .paused, .paused, .recording, .paused, .saving]
        #expect(states(after: modes) == [false, true, true, false, false, true, false, false])
    }

    @Test func finishingWithoutAPauseLetsTheScreenTurnOff() {
        #expect(states(after: [.recording, .saving, .saved, .idle]) == [true, false, false, false])
    }

    @Test func aRecordingRestoredWhilePausedLetsTheScreenTurnOff() {
        #expect(states(after: [.paused, .recording]) == [false, true])
    }

    /// An import turned the idle timer off first: pausing the recording must not turn it on again.
    @Test func anotherReasonToStayOnIsLeftAlone() {
        #expect(states(after: [.recording, .paused], startingWith: true) == [true, true])
    }

    /// The import finished while recording and turned the idle timer on: the recording takes over.
    @Test func recordingTakesOverWhenTheOtherReasonEnds() {
        var lock = RecordingScreenLock()
        let duringImport = lock.idleTimerDisabled(for: .recording, now: true)
        let afterImport = lock.idleTimerDisabled(for: .recording, now: false)
        let paused = lock.idleTimerDisabled(for: .paused, now: true)
        #expect(duringImport)
        #expect(afterImport)
        #expect(!paused)
    }
}
