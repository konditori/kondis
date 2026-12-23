import Foundation

/// The shared translation catalog (`i18n/*.json` at the repository root), bundled into the app as is.
///
/// Values use `{name}` placeholders. [Translations.string] fills them from its arguments in the order each
/// name first appears, the same contract as the Android client's generated `%1$s` resources, so a call
/// reads `tr("server_unreachable_reason", reason)` on both platforms.
public final class Translations: Sendable {
    public let locale: String
    private let strings: [String: String]
    private let fallback: [String: String]

    public init(locale: String, strings: [String: String], fallback: [String: String]) {
        self.locale = locale
        self.strings = strings
        self.fallback = fallback
    }

    /// Loads `en.json` and the best match for [preferredLanguages] from [directory].
    public convenience init(directory: URL, preferredLanguages: [String]) {
        func load(_ code: String) -> [String: String]? {
            let url = directory.appendingPathComponent("\(code).json")
            guard let data = try? Data(contentsOf: url) else { return nil }
            return try? JSONDecoder().decode([String: String].self, from: data)
        }
        let english = load("en") ?? [:]
        let available = (try? FileManager.default.contentsOfDirectory(atPath: directory.path))?
            .filter { $0.hasSuffix(".json") }
            .map { String($0.dropLast(".json".count)) } ?? ["en"]
        let code = Self.bestMatch(preferredLanguages: preferredLanguages, available: available)
        self.init(locale: code, strings: load(code) ?? english, fallback: english)
    }

    /// The catalog for the first preferred language there is one for: an exact tag (`pt-BR`), then the
    /// language alone (`sv` for `sv-SE`). English otherwise.
    public static func bestMatch(preferredLanguages: [String], available: [String]) -> String {
        let lookup = Dictionary(available.map { ($0.lowercased(), $0) }, uniquingKeysWith: { first, _ in first })
        for language in preferredLanguages {
            let tag = language.replacingOccurrences(of: "_", with: "-").lowercased()
            if let match = lookup[tag] { return match }
            // "zh-Hant-TW" tries "zh-hant", then "zh".
            var parts = tag.split(separator: "-")
            while parts.count > 1 {
                parts.removeLast()
                if let match = lookup[parts.joined(separator: "-")] { return match }
            }
        }
        return "en"
    }

    public func has(_ key: String) -> Bool { strings[key] != nil || fallback[key] != nil }

    /// The text for [key] with its placeholders filled from [arguments]. A missing key shows as the key, so a
    /// gap is visible instead of crashing; `mise run //:i18n:check` keeps the keys the code uses valid.
    public func string(_ key: String, _ arguments: [String] = []) -> String {
        guard let template = strings[key] ?? fallback[key] else { return key }
        return Self.format(template, arguments)
    }

    public static func format(_ template: String, _ arguments: [String]) -> String {
        if isPlain(template) { return template }
        var order: [String: Int] = [:]
        var result = ""
        var index = template.startIndex
        while index < template.endIndex {
            if template[index] == "{",
               let close = template[index...].firstIndex(of: "}"),
               Self.isPlaceholderName(template[template.index(after: index) ..< close]) {
                let name = String(template[template.index(after: index) ..< close])
                let position = order[name] ?? order.count
                order[name] = position
                result += position < arguments.count ? arguments[position] : "{\(name)}"
                index = template.index(after: close)
            } else {
                result.append(template[index])
                index = template.index(after: index)
            }
        }
        return result.replacingOccurrences(of: "...", with: "…")
    }

    /// Whether a template, as most are, has no placeholder and no three dots to make an ellipsis of.
    private static func isPlain(_ template: String) -> Bool {
        var dots = 0
        for byte in template.utf8 {
            if byte == UInt8(ascii: "{") { return false }
            dots = byte == UInt8(ascii: ".") ? dots + 1 : 0
            if dots == 3 { return false }
        }
        return true
    }

    private static func isPlaceholderName(_ name: Substring) -> Bool {
        guard let first = name.first, first.isASCII, first.isLetter else { return false }
        return name.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }
    }
}
