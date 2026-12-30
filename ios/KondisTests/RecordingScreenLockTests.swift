import KondisCore
import Testing
@testable import Kondis

@MainActor
struct RecordingScreenLockTests {
    @Test func theScreenStaysOnOnlyWhileRecording() {
        var lock = RecordingScreenLock()
        var disabled = false
        let steps: [(RecordingMode, Bool)] = [
            (.idle, false), (.recording, true), (.recording, true), (.paused, false), (.paused, false),
            (.recording, true), (.paused, false), (.saving, false), (.saved, false), (.idle, false),
        ]
        for (mode, expected) in steps {
            disabled = lock.idleTimerDisabled(for: mode, now: disabled)
            #expect(disabled == expected, "\(mode)")
        }
    }

    @Test func finishingWithoutAPauseLetsTheScreenTurnOff() {
        var lock = RecordingScreenLock()
        #expect(lock.idleTimerDisabled(for: .recording, now: false))
        #expect(!lock.idleTimerDisabled(for: .saving, now: true))
    }

    @Test func aRecordingRestoredWhilePausedLetsTheScreenTurnOff() {
        var lock = RecordingScreenLock()
        #expect(!lock.idleTimerDisabled(for: .paused, now: false))
    }

    /// An import turned the idle timer off first: pausing the recording must not turn it on again.
    @Test func anotherReasonToStayOnIsLeftAlone() {
        var lock = RecordingScreenLock()
        #expect(lock.idleTimerDisabled(for: .recording, now: true))
        #expect(lock.idleTimerDisabled(for: .paused, now: true))
    }

    /// The import finished while recording and turned the idle timer on: the recording takes over.
    @Test func recordingTakesOverWhenTheOtherReasonEnds() {
        var lock = RecordingScreenLock()
        #expect(lock.idleTimerDisabled(for: .recording, now: true))
        #expect(lock.idleTimerDisabled(for: .recording, now: false))
        #expect(!lock.idleTimerDisabled(for: .paused, now: true))
    }
}
