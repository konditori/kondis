import Foundation

/// Which file next to the checkpoint holds the recording's points, and how much of it counts. Every recording
/// gets a new file, so nothing is ever written over points a checkpoint still needs.
///
/// One line per point: latitude, longitude, altitude or nothing, seconds since 2001 (as `Date` counts, so the
/// time comes back exactly) and accuracy.
public struct RecordingPointsFile: Codable, Hashable, Sendable {
    private static let prefix = "recording-points-"

    public private(set) var name = "\(prefix)\(UUID().uuidString.lowercased()).csv"
    public private(set) var count = 0
    public private(set) var bytes: UInt64 = 0

    /// Whether every byte that counts is still there.
    func isComplete(in directory: URL) -> Bool {
        let attributes = try? FileManager.default.attributesOfItem(atPath: directory.appendingPathComponent(name).path)
        return ((attributes?[.size] as? NSNumber)?.uint64Value ?? 0) >= bytes
    }

    /// Adds those of [points], a whole recording, that are not in the file yet, over what a failed checkpoint may
    /// have left there. They are on the disk when this returns, before the checkpoint that counts them.
    mutating func store(_ points: [TrackPoint], in directory: URL) throws {
        let added = points[count...]
        guard !added.isEmpty else { return }
        let url = directory.appendingPathComponent(name)
        if bytes == 0 { try Self.create(url) }
        let data = Data(added.map(Self.line).joined().utf8)
        let handle = try FileHandle(forWritingTo: url)
        defer { try? handle.close() }
        try handle.truncate(atOffset: bytes)
        try handle.write(contentsOf: data)
        try handle.synchronize()
        count = points.count
        bytes += UInt64(data.count)
    }

    /// The points that count, without any that are damaged.
    func read(in directory: URL) throws -> [TrackPoint] {
        let data = try Data(contentsOf: directory.appendingPathComponent(name))
        return data.prefix(Int(clamping: bytes)).split(separator: UInt8(ascii: "\n")).compactMap(Self.point)
    }

    func remove(in directory: URL) {
        try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
    }

    static func removeAll(in directory: URL, except name: String?) {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        for other in names where other.hasPrefix(prefix) && other != name {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(other))
        }
    }

    private static func create(_ url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        #if os(iOS)
            try Data().write(to: url, options: [.completeFileProtectionUntilFirstUserAuthentication])
        #else
            try Data().write(to: url)
        #endif
        var fileURL = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? fileURL.setResourceValues(values)
    }

    private static func line(_ point: TrackPoint) -> String {
        let altitude = point.altitude.map { "\($0)" } ?? ""
        let recordedAt = point.recordedAt.timeIntervalSinceReferenceDate
        return "\(point.latitude),\(point.longitude),\(altitude),\(recordedAt),\(point.accuracyMeters)\n"
    }

    private static func point(_ line: Data) -> TrackPoint? {
        let fields = String(decoding: line, as: UTF8.self).split(separator: ",", omittingEmptySubsequences: false)
        guard fields.count == 5, let latitude = Double(fields[0]), let longitude = Double(fields[1]),
              let recordedAt = Double(fields[3]), let accuracy = Float(fields[4])
        else { return nil }
        let altitude = Double(fields[2])
        guard altitude != nil || fields[2].isEmpty else { return nil }
        return TrackPoint(
            latitude: latitude,
            longitude: longitude,
            altitude: altitude,
            recordedAt: Date(timeIntervalSinceReferenceDate: recordedAt),
            accuracyMeters: accuracy
        )
    }
}
