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

    /// Sports where the athlete is carried along (wheels, a hull, a board), which location services
    /// track as vehicular movement rather than on foot.
    public static func isVehicular(_ sport: String) -> Bool {
        let vehicular: Set<String> = [
            "velomobile", "handcycle", "wheelchair", "rowing", "canoeing", "kayaking", "sail", "windsurf",
            "kitesurf", "stand_up_paddling", "surfing", "skateboard", "inline_skate", "roller_ski",
        ]
        return sport.contains("ride") || vehicular.contains(sport)
    }
}
