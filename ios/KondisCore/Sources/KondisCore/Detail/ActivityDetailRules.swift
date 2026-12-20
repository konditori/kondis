import Foundation

/// What the activity detail screen shows and allows, as the Android client's ActivityDetailScreen decides it.
public enum ActivityDetailRules {
    /// Recordings saved on the device and not yet uploaded carry ids with this prefix. They cannot be edited,
    /// liked or discussed until they sync.
    public static let localActivityIdPrefix = "local-"

    public static func isQueuedForSync(_ id: String) -> Bool { id.hasPrefix(localActivityIdPrefix) }

    /// Rides show speed and their best efforts come from the ride rankings; everything else counts as a run.
    public static func isCycling(_ sport: String) -> Bool { sport.contains("ride") || sport.contains("bike") }

    /// Runs show pace in the stat strip; other sports show average speed.
    public static func isRun(_ sport: String) -> Bool { sport.contains("run") }

    /// The sport the best-effort history of [sport] is ranked under.
    public static func bestEffortSport(for sport: String) -> String { isCycling(sport) ? "ride" : "run" }

    /// A route needs two points to draw.
    public static func hasRoute(_ track: Track?) -> Bool { (track?.coordinates.count ?? 0) > 1 }

    /// Where to pin an activity that has no route to draw, such as a strength workout: its location, when it
    /// is a valid one. Nil when there is a route, which shows instead.
    public static func place(track: Track?, location: GeoPoint?) -> GeoPoint? {
        guard !hasRoute(track), let location, location.latitude.isFinite, location.longitude.isFinite,
              (-90 ... 90).contains(location.latitude), (-180 ... 180).contains(location.longitude)
        else { return nil }
        return location
    }

    /// The "repeated route" link shows once another activity shares the route.
    public static func showsMatchedRoutes(_ count: Int?) -> Bool { (count ?? 0) > 1 }

    /// The image path to show for [image]: the display size, else the original, else the thumbnail. A video's
    /// original is the video file, so a video shows its poster frame or thumbnail only.
    public static func displayPath(_ image: ActivityImage) -> String? {
        image.isVideo ? image.preview ?? image.thumbnail : image.preview ?? image.original ?? image.thumbnail
    }

    /// The small path for a gallery thumbnail; never a video's original, which is not an image.
    public static func thumbnailPath(_ image: ActivityImage) -> String? {
        image.isVideo ? image.thumbnail ?? image.preview : image.thumbnail ?? image.preview ?? image.original
    }

    /// The MP4 a ready video plays from; nil for photos.
    public static func videoPath(_ image: ActivityImage) -> String? {
        image.isVideo ? image.video : nil
    }

    /// The photo formats the server reads, by file extension (server/src/config/upload-formats.ts). Anything
    /// else is re-encoded as JPEG before it is sent.
    public static let uploadableImageExtensions: Set<String> = ["jpg", "jpeg", "png", "webp", "heic", "heif", "avif"]

    public static func isUploadableImageExtension(_ fileExtension: String) -> Bool {
        uploadableImageExtensions.contains(fileExtension.lowercased())
    }

    /// A tag the editor offers, with the translation key of its label.
    public struct EditableTag: Hashable, Sendable, Identifiable {
        public var tag: String
        public var key: String
        public var id: String { tag }
    }

    /// The tags the editor offers.
    public static let editableTags: [EditableTag] = [
        "race", "commute", "workout", "recovery", "with_kid", "with_pet", "competition", "for_a_cause",
    ].map { EditableTag(tag: $0, key: $0) }

    /// [tags] with [tag] added, or removed when it is already there. The order the user picked them in stays.
    public static func toggled(_ tags: [String], _ tag: String) -> [String] {
        tags.contains(tag) ? tags.filter { $0 != tag } : tags + [tag]
    }

    /// The editor's draft as the update to send: blank text clears the name or description.
    public static func update(
        name: String,
        description: String,
        sport: String,
        excludeFromRankings: Bool,
        tags: [String]
    ) -> ActivityUpdate {
        func nonBlank(_ text: String) -> String? {
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }
        return ActivityUpdate(
            name: nonBlank(name),
            description: nonBlank(description),
            excludeFromRankings: excludeFromRankings,
            sport: sport,
            tags: tags
        )
    }

    // MARK: Sports the editor offers: the record screen's list

    /// The popular sports and the rest (sorted by label) whose label contains [query], ignoring case. The
    /// activity's own sport is offered even when the lists do not know it, so saving never changes it silently.
    public static func sportChoices(
        query: String,
        current: String? = nil,
        label: (String) -> String = { sportLabel($0) }
    ) -> (popular: [String], more: [String]) {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        func matches(_ sport: String) -> Bool {
            needle.isEmpty || label(sport).range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
        var others = RecordSports.all.filter { !RecordSports.common.contains($0) }
        if let current, !RecordSports.common.contains(current), !others.contains(current) { others.append(current) }
        return (
            RecordSports.common.filter(matches),
            others.filter(matches).sorted { label($0).localizedCaseInsensitiveCompare(label($1)) == .orderedAscending }
        )
    }
}
