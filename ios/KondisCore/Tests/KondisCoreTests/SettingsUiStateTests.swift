import Testing
@testable import KondisCore

/// Ported from the Android client's ui/settings/SettingsUiStateTest.kt.
struct SettingsUiStateTests {
    @Test func serverIsInactiveWhenSignedOut() {
        #expect(!SettingsUiState().serverActive)
    }

    @Test func serverIsActiveWithAKondisSession() {
        #expect(SettingsUiState(accessToken: "token").serverActive)
    }

    @Test func serverIsActiveWhenAnAccountIsSelected() {
        #expect(SettingsUiState(accountId: "account").serverActive)
    }

    @Test func theDraftStartsAtTheSavedServer() {
        #expect(SettingsUiState(serverUrl: "https://kondis.example").serverUrlDraft == "https://kondis.example")
    }

    @Test func versionInfoReadsTheInfoPlist() {
        let info = AppVersionInfo(infoDictionary: [
            "CFBundleShortVersionString": "0.2.0",
            "CFBundleVersion": "14",
            "KondisCommit": "6a09c967d9eac8996b215e1a8957c10190e3e0f0",
        ])
        #expect(info.versionLabel == "0.2.0 (14)")
        #expect(info.shortCommit == "6a09c967d9ea")
    }

    @Test func anUnstampedBuildHasNoCommit() {
        #expect(AppVersionInfo(infoDictionary: ["KondisCommit": ""]).commit == nil)
        #expect(AppVersionInfo(infoDictionary: ["KondisCommit": "$(KONDIS_COMMIT)"]).commit == nil)
        #expect(AppVersionInfo(infoDictionary: [:]).versionLabel == "— (—)")
    }
}
