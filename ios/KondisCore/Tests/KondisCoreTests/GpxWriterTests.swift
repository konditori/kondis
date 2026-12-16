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
}
