import KondisCore

/// Keeps the screen on while recording, as a sports watch's would stay on, and lets it turn off while paused.
struct RecordingScreenLock {
    /// True when the recording turned the idle timer off, so a Google Takeout import that keeps the screen on
    /// for itself is left alone.
    private var holding = false

    /// Whether the idle timer should be off for [mode], given that it is [disabled] now.
    mutating func idleTimerDisabled(for mode: RecordingMode, now disabled: Bool) -> Bool {
        if mode == .recording {
            if !disabled { holding = true }
            return true
        }
        defer { holding = false }
        return holding ? false : disabled
    }
}
