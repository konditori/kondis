import Foundation
import Testing
@testable import KondisCore

struct GpxWriterTests {
    private let start = Date(timeIntervalSince1970: 1_786_600_800) // 2026-08-13T06:00:00Z

    @Test func writesStandardsBasedTrackWithTimestampsAndElevation() throws {
        let destination = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString).appendingPathComponent("kondis.gpx")
        defer { try? FileManager.default.removeItem(at: destination.deletingLastPathComponent()) }
        let recording = RecordingState(
            mode: .saving,
            startedAt: start,
            elapsedSeconds: 10,
            points: [
                TrackPoint(latitude: 57.7, longitude: 11.9, altitude: 14.25, recordedAt: start, accuracyMeters: 3),
                TrackPoint(latitude: 57.7001, longitude: 11.9001, recordedAt: start + 10, accuracyMeters: 4),
            ]
        )

        try GpxWriter.write(to: destination, recording: recording, sport: "trail_run")
        let xml = try String(contentsOf: destination, encoding: .utf8)

        #expect(xml.contains("<gpx version=\"1.1\""))
        #expect(xml.contains("<trkpt lat=\"57.7\" lon=\"11.9\"><ele>14.25</ele>"))
        #expect(xml.contains("<time>2026-08-13T06:00:10Z</time>"))
        #expect(xml.contains("<metadata><time>2026-08-13T06:00:00Z</time></metadata>"))
        #expect(xml.contains("<name>trail_run</name><type>trail_run</type>"))
        #expect(xml.components(separatedBy: "<trkpt").count - 1 == 2)
    }

    @Test func refusesToCreateAnEmptyWorkout() {
        #expect(throws: EmptyRecordingError.self) {
            try GpxWriter.gpx(RecordingState(), sport: "run")
        }
    }

    @Test func escapesTheTitleAndKeepsMilliseconds() throws {
        let recording = RecordingState(startedAt: start, points: [
            TrackPoint(latitude: -0.00001, longitude: 1e-8, recordedAt: start + 0.25, accuracyMeters: 3),
        ])

        let xml = try GpxWriter.gpx(recording, sport: "run", title: "Tom & Jerry's <run>")

        #expect(xml.contains("<name>Tom &amp; Jerry&apos;s &lt;run&gt;</name>"))
        #expect(xml.contains("<time>2026-08-13T06:00:00.250Z</time>"))
        // Never exponent notation, which GPX does not allow.
        #expect(xml.contains("<trkpt lat=\"-0.00001\" lon=\"0\">"))
    }

    @Test func writesNumbersPlainlyWhateverTheirSize() {
        #expect(GpxWriter.fixed(-1234.5, digits: 2) == "-1234.50")
        #expect(GpxWriter.fixed(0.125, digits: 2) == "0.12")
        #expect(GpxWriter.fixed(0.375, digits: 2) == "0.38")
        #expect(GpxWriter.fixed(-0.001, digits: 2) == "-0.00")
        #expect(GpxWriter.coordinate(-179.99999994) == "-179.9999999")
        #expect(GpxWriter.coordinate(179.99999996) == "180")
        #expect(GpxWriter.coordinate(-0.0) == "0")
        #expect(GpxWriter.coordinate(-5e-9) == "0")
        #expect(GpxWriter.coordinate(1e16) == "10000000000000000")
    }

    @Test func writesTheSameNumbersAsAPosixLocale() {
        let posix = Locale(identifier: "en_US_POSIX")
        // Steps that share no divisor with the ranges, so the values have all their decimals.
        for step in 0 ..< 500 {
            let degrees = (Double(step) * 77.123456789012).truncatingRemainder(dividingBy: 360) - 180
            let metres = (Double(step) * 911.98765432109).truncatingRemainder(dividingBy: 9300) - 430
            #expect(GpxWriter.fixed(degrees, digits: 7) == String(format: "%.7f", locale: posix, degrees))
            #expect(GpxWriter.fixed(metres, digits: 2) == String(format: "%.2f", locale: posix, metres))
        }
    }
}
