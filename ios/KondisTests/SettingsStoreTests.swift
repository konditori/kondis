import Foundation
import KondisCore
import Testing
import UIKit
@testable import Kondis

@MainActor
struct SettingsStoreTests {
    private func store() -> SettingsStore {
        let suite = "kondis-tests-\(UUID().uuidString)"
        return SettingsStore(defaults: UserDefaults(suiteName: suite)!)
    }

    @Test func serverAddressIsNormalized() throws {
        let store = store()
        try store.setServerUrl("kondis.example.com/")
        #expect(store.load().serverUrl == "https://kondis.example.com")
        #expect(throws: KondisError.self) { try store.setServerUrl("https://kondis.example.com/api/v1") }
    }

    /// Deleting the app removes its settings, but not what it kept in the keychain.
    @Test func aTokenFromBeforeAReinstallIsNoSession() throws {
        let before = store()
        try before.setServerUrl("https://kondis.example")
        before.setAccessToken("left-behind")

        let reinstalled = store()
        #expect(reinstalled.load().accessToken == nil)
        try reinstalled.setServerUrl("https://kondis.example")
        #expect(reinstalled.load().accessToken == nil)
    }

    @Test func aPendingUnitChoiceIsNotReplacedByTheAccount() {
        let store = store()
        store.setUnitSystem(.imperial, pending: true)
        store.adoptAccountUnitSystem("metric")
        #expect(store.load().unitSystem == .imperial)
        #expect(store.pendingUnitSystem() == .imperial)

        store.setUnitSystem(.imperial)
        store.adoptAccountUnitSystem("metric")
        #expect(store.load().unitSystem == .metric)
        #expect(store.pendingUnitSystem() == nil)
    }

    @Test func accountKeyAndRoleFollowTheAccount() throws {
        let store = store()
        try store.setServerUrl("https://kondis.example")
        store.setAccount(id: "u1", role: "admin")
        let settings = store.load()
        #expect(settings.accountKey == "https://kondis.example|u1")
        #expect(settings.isAdmin)
    }
}

@MainActor
struct NavigatorTests {
    @Test func pushAndPopStayOnTheCurrentTab() {
        let navigator = Navigator()
        navigator.push(.activity(id: "a"))
        navigator.show(.you, path: [.settings])
        navigator.push(.jobQueues)
        #expect(navigator.paths[.home] == [.activity(id: "a")])
        #expect(navigator.paths[.you] == [.settings, .jobQueues])
        navigator.pop()
        #expect(navigator.paths[.you] == [.settings])
    }

    @Test func feedColumnReplacesWhatItOpened() {
        let navigator = Navigator()
        navigator.feedColumnPath.wrappedValue = [.activity(id: "a")]
        navigator.push(.discussion(activityId: "a"))
        #expect(navigator.paths[.home] == [.activity(id: "a"), .discussion(activityId: "a")])
        // The feed column itself never shows a pushed screen.
        #expect(navigator.feedColumnPath.wrappedValue.isEmpty)
        navigator.feedColumnPath.wrappedValue = [.activity(id: "b")]
        #expect(navigator.paths[.home] == [.activity(id: "b")])
        navigator.openFromFeedColumn(.activity(id: "c"))
        #expect(navigator.paths[.home] == [.activity(id: "c")])
    }

    @Test func ownProfileOpensTheYouTab() {
        let navigator = Navigator()
        navigator.openProfile("me", accountId: "me")
        #expect(navigator.tab == .you)
        navigator.show(.home)
        navigator.openProfile("someone", accountId: "me")
        #expect(navigator.paths[.home] == [.profile(userId: "someone")])
    }
}

struct BundledTranslationsTests {
    /// The shared catalog is bundled, so every key the app uses resolves instead of showing the key.
    @Test func catalogIsBundled() {
        #expect(Bundle.main.url(forResource: "i18n", withExtension: nil) != nil)
        #expect(tr("common_cancel") != "common_cancel")
        #expect(tr("server_unreachable_reason", "offline").hasSuffix("offline"))
    }

    @Test func fontsAreRegistered() {
        for name in ["FamiljenGrotesk-Regular", "FamiljenGrotesk-Medium", "FamiljenGrotesk-SemiBold", "FamiljenGrotesk-Bold"] {
            #expect(UIFont(name: name, size: 14) != nil, "\(name) is not registered")
        }
    }
}
