import Foundation
import KondisCore

/// The app's translations: the bundled `i18n/*.json` catalog in the device's preferred language.
enum AppTranslations {
    nonisolated static let shared: Translations = {
        guard let directory = Bundle.main.url(forResource: "i18n", withExtension: nil) else {
            return Translations(locale: "en", strings: [:], fallback: [:])
        }
        return Translations(directory: directory, preferredLanguages: Locale.preferredLanguages)
    }()
}

/// The translated text for [key] in the shared catalog, with its `{placeholders}` filled from [arguments] in
/// order. Every user-visible string goes through here; `mise run //:i18n:check` checks the keys.
nonisolated func tr(_ key: String, _ arguments: Any...) -> String {
    AppTranslations.shared.string(key, arguments.map { String(describing: $0) })
}
