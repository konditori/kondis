import Foundation

/// The sports the record screen offers, as the Android client's activity type picker lists them.
public enum RecordSports {
    public static let common = [
        "run", "ride", "walk", "hike", "swim", "trail_run", "mountain_bike_ride", "gravel_ride", "e_bike_ride",
        "virtual_ride", "rowing", "canoeing",
    ]

    public static let all = [
        "alpine_ski", "backcountry_ski", "badminton", "basketball", "canoeing", "cricket", "cross_country_ski",
        "crossfit", "dance", "e_bike_ride", "elliptical", "e_mountain_bike_ride", "golf", "gravel_ride", "handcycle",
        "high_intensity_interval_training", "hike", "ice_skate", "inline_skate", "kayaking", "kitesurf",
        "mountain_bike_ride", "padel", "physical_therapy", "pickleball", "pilates", "racquetball", "ride",
        "rock_climbing", "roller_ski", "rowing", "run", "sail", "skateboard", "snowboard", "snowshoe", "soccer",
        "squash", "stair_stepper", "stand_up_paddling", "surfing", "swim", "table_tennis", "tennis", "trail_run",
        "velomobile", "virtual_ride", "virtual_row", "virtual_run", "volleyball", "walk", "weight_training",
        "wheelchair", "windsurf", "workout", "yoga", "other",
    ]

    /// Rides show speed instead of pace.
    public static let rides: Set<String> = ["ride", "mountain_bike_ride", "gravel_ride", "e_bike_ride", "virtual_ride"]

    public static func isRide(_ sport: String) -> Bool { rides.contains(sport) }

    /// Sports where the athlete is carried along (wheels, a hull, a board), which location services
    /// track as vehicular movement rather than on foot.
    public static func isVehicular(_ sport: String) -> Bool {
        let vehicular: Set<String> = [
            "velomobile", "handcycle", "wheelchair", "rowing", "canoeing", "kayaking", "sail", "windsurf",
            "kitesurf", "stand_up_paddling", "surfing", "skateboard", "inline_skate", "roller_ski",
        ]
        return sport.contains("ride") || vehicular.contains(sport)
    }

    /// The popular sports and the rest (sorted by label) whose label contains [query], ignoring case.
    public static func search(
        _ query: String,
        label: (String) -> String = { sportLabel($0) }
    ) -> (common: [String], more: [String]) {
        let normalized = query.trimmingCharacters(in: .whitespacesAndNewlines)
        func matches(_ sport: String) -> Bool {
            normalized.isEmpty || label(sport).range(of: normalized, options: [.caseInsensitive]) != nil
        }
        let commonSet = Set(common)
        let more = all
            .filter { !commonSet.contains($0) && matches($0) }
            .sorted { label($0) < label($1) }
        return (common.filter(matches), more)
    }
}
