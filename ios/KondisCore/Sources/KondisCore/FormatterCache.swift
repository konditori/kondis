import Foundation

/// Formatters ready to use. Setting one up reads the locale's patterns and costs far more than using it, and a
/// list asks for one or more per row. They are never changed once made, so any thread may use them.
final class FormatterCache: @unchecked Sendable {
    static let shared = FormatterCache()

    enum DateLayout: Hashable {
        case styles(date: DateFormatter.Style, time: DateFormatter.Style)
        /// Fields such as "dMMM", in the order and words of the locale.
        case template(String)
        /// An exact pattern such as "LLLL yyyy".
        case pattern(String)
    }

    private struct DateKey: Hashable {
        var layout: DateLayout
        var locale: Locale
        var timeZone: TimeZone
    }

    private let lock = NSLock()
    private var dates: [DateKey: DateFormatter] = [:]
    private var wholeNumbers: [Locale: NumberFormatter] = [:]

    private init() {
        // The device's 12 or 24-hour setting changes what a formatter writes, but not the locale's identifier.
        _ = NotificationCenter.default.addObserver(
            forName: NSLocale.currentLocaleDidChangeNotification, object: nil, queue: nil
        ) { [weak self] _ in self?.clear() }
    }

    func string(from date: Date, _ layout: DateLayout, locale: Locale, timeZone: TimeZone) -> String {
        let key = DateKey(layout: layout, locale: locale, timeZone: timeZone)
        let formatter = lock.withLock {
            if let cached = dates[key] { return cached }
            let formatter = DateFormatter()
            formatter.locale = locale
            formatter.timeZone = timeZone
            switch layout {
            case let .styles(date, time):
                formatter.dateStyle = date
                formatter.timeStyle = time
            case let .template(template): formatter.setLocalizedDateFormatFromTemplate(template)
            case let .pattern(pattern): formatter.dateFormat = pattern
            }
            dates[key] = formatter
            return formatter
        }
        return formatter.string(from: date)
    }

    /// `value` without decimals, with the locale's grouping.
    func wholeNumber(_ value: Double, locale: Locale) -> String? {
        let formatter = lock.withLock {
            if let cached = wholeNumbers[locale] { return cached }
            let formatter = NumberFormatter()
            formatter.locale = locale
            formatter.numberStyle = .decimal
            formatter.usesGroupingSeparator = true
            formatter.maximumFractionDigits = 0
            wholeNumbers[locale] = formatter
            return formatter
        }
        return formatter.string(from: NSNumber(value: value))
    }

    private func clear() {
        lock.withLock {
            dates = [:]
            wholeNumbers = [:]
        }
    }
}
