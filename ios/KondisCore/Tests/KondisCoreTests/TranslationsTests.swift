import Foundation
import Testing
@testable import KondisCore

struct TranslationsTests {
    private let catalogs = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("i18n")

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

    /// Every catalog in the repository loads; `mise run //:i18n:check` compares their keys and placeholders.
    @Test func repositoryCatalogsLoad() {
        let english = Translations(directory: catalogs, preferredLanguages: ["en"])
        #expect(english.string("common_cancel") == "Cancel")
        let swedish = Translations(directory: catalogs, preferredLanguages: ["sv-SE"])
        #expect(swedish.locale == "sv")
        #expect(swedish.string("common_cancel") != "common_cancel")
    }

    /// The apps fill placeholders in the order they come, so a translation that turned them around would show the
    /// values swapped.
    @Test func everyTranslationHasItsPlaceholdersInTheOrderOfEnglish() throws {
        func placeholders(_ text: String) -> [String] {
            var names: [String] = []
            for match in text.matches(of: /\{([A-Za-z][A-Za-z0-9_]*)\}/) where !names.contains(String(match.1)) {
                names.append(String(match.1))
            }
            return names
        }
        func catalog(_ url: URL) throws -> [String: String] {
            try JSONDecoder().decode([String: String].self, from: Data(contentsOf: url))
        }
        let english = try catalog(catalogs.appendingPathComponent("en.json"))
        let files = try FileManager.default.contentsOfDirectory(at: catalogs, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
        #expect(files.count > 1)
        for file in files {
            for (key, text) in try catalog(file) {
                #expect(placeholders(text) == placeholders(english[key] ?? ""), "\(key) in \(file.lastPathComponent)")
            }
        }
    }
}
