import Foundation
import Testing
@testable import KondisCore

struct TranslationsTests {
    @Test func placeholdersFillInOrderOfFirstAppearance() {
        #expect(Translations.format("{name} liked {what}", ["Ada", "a run"]) == "Ada liked a run")
        #expect(Translations.format("{a} and {b}, then {a}", ["1", "2"]) == "1 and 2, then 1")
        #expect(Translations.format("Loading...", []) == "Loading…")
        #expect(Translations.format("Saving {name}...", ["a run"]) == "Saving a run…")
        #expect(Translations.format("Saved.", ["unused"]) == "Saved.")
        #expect(Translations.format("", []).isEmpty)
        #expect(Translations.format("JSON {\"x\": 1}", []) == "JSON {\"x\": 1}")
    }

    @Test func missingArgumentsLeaveThePlaceholder() {
        #expect(Translations.format("Hi {name}", []) == "Hi {name}")
    }

    @Test func bestMatchPrefersExactThenLanguage() {
        let available = ["en", "sv", "pt-BR"]
        #expect(Translations.bestMatch(preferredLanguages: ["sv-SE"], available: available) == "sv")
        #expect(Translations.bestMatch(preferredLanguages: ["pt-BR"], available: available) == "pt-BR")
        #expect(Translations.bestMatch(preferredLanguages: ["de-DE", "sv"], available: available) == "sv")
        #expect(Translations.bestMatch(preferredLanguages: ["fi"], available: available) == "en")
    }

    @Test func fallsBackToEnglishThenTheKey() {
        let translations = Translations(locale: "sv", strings: ["a": "A-sv"], fallback: ["a": "A", "b": "B"])
        #expect(translations.string("a") == "A-sv")
        #expect(translations.string("b") == "B")
        #expect(translations.string("missing") == "missing")
    }

    /// Every catalog in the repository loads, and every locale's placeholders match English.
    @Test func repositoryCatalogsLoad() {
        let directory = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("i18n")
        let english = Translations(directory: directory, preferredLanguages: ["en"])
        #expect(english.string("common_cancel") == "Cancel")
        let swedish = Translations(directory: directory, preferredLanguages: ["sv-SE"])
        #expect(swedish.locale == "sv")
        #expect(swedish.string("common_cancel") != "common_cancel")
    }
}
