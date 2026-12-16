import Foundation

/// A recording without a single GPS point cannot become an activity.
public struct EmptyRecordingError: Error, Hashable, Sendable {
    public init() {}
}

/// Writes a finished recording as GPX 1.1, the file the server's upload endpoint parses.
public enum GpxWriter {
    public static func gpx(_ recording: RecordingState, sport: String, title: String? = nil) throws -> String {
        guard let first = recording.points.first else { throw EmptyRecordingError() }
        let points = recording.points.map { point in
            let elevation = point.altitude.map { "<ele>\(fixed($0, digits: 2))</ele>" } ?? ""
            return "      <trkpt lat=\"\(coordinate(point.latitude))\" lon=\"\(coordinate(point.longitude))\">" +
                "\(elevation)<time>\(instant(point.recordedAt))</time></trkpt>"
        }
        let name = xmlEscape(title ?? sport)
        return """
        <?xml version="1.0" encoding="UTF-8"?>
        <gpx version="1.1" creator="Kondis iOS" xmlns="http://www.topografix.com/GPX/1/1">
          <metadata><time>\(instant(recording.startedAt ?? first.recordedAt))</time></metadata>
          <trk><name>\(name)</name><type>\(xmlEscape(sport))</type><trkseg>
        \(points.joined(separator: "\n"))
          </trkseg></trk>
        </gpx>

        """
    }

    /// Writes the GPX to [destination] atomically and returns it.
    @discardableResult
    public static func write(
        to destination: URL,
        recording: RecordingState,
        sport: String,
        title: String? = nil
    ) throws -> URL {
        let text = try gpx(recording, sport: sport, title: title)
        try FileManager.default.createDirectory(
            at: destination.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try Data(text.utf8).write(to: destination, options: [.atomic])
        return destination
    }

    /// Up to seven decimals (about a centimetre) without trailing zeros, and never in exponent notation,
    /// which GPX's xsd:decimal does not allow.
    static func coordinate(_ value: Double) -> String {
        var text = fixed(value, digits: 7)
        if text.contains(".") {
            while text.hasSuffix("0") { text.removeLast() }
            if text.hasSuffix(".") { text.removeLast() }
        }
        return text == "-0" ? "0" : text
    }

    static func fixed(_ value: Double, digits: Int) -> String {
        String(format: "%.\(digits)f", locale: Locale(identifier: "en_US_POSIX"), value)
    }

    /// UTC like java.time's Instant.toString: whole seconds when there is no fraction, else milliseconds.
    static func instant(_ date: Date) -> String {
        let milliseconds = (date.timeIntervalSince1970 * 1000).rounded()
        let rounded = Date(timeIntervalSince1970: milliseconds / 1000)
        if milliseconds.truncatingRemainder(dividingBy: 1000) == 0 {
            return wholeSecondFormatter.string(from: rounded)
        }
        return KondisDate.string(from: rounded)
    }

    // ISO8601DateFormatter is thread-safe; it is only configured here.
    private nonisolated(unsafe) static let wholeSecondFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    static func xmlEscape(_ text: String) -> String {
        text
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&apos;")
    }
}
