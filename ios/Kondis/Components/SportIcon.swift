import SwiftUI

/// The SF Symbol for a sport, following the Android client's sportIcon groups.
nonisolated func sportIcon(_ sport: String) -> String {
    if sport.contains("ride") || sport == "velomobile" || sport == "handcycle" { return "figure.outdoor.cycle" }
    if sport.contains("run") { return "figure.run" }
    if sport == "walk" { return "figure.walk" }
    if sport == "hike" || sport == "snowshoe" { return "figure.hiking" }
    if sport == "snowboard" { return "figure.snowboarding" }
    if sport.contains("ski") { return "figure.skiing.downhill" }
    if sport == "swim" { return "figure.pool.swim" }
    if ["kayaking", "canoeing", "rowing", "sail", "surfing", "stand_up_paddling"].contains(sport) {
        return "figure.rower"
    }
    if ["weight_training", "crossfit", "high_intensity_interval_training"].contains(sport) {
        return "figure.strengthtraining.traditional"
    }
    if sport == "rock_climbing" { return "figure.climbing" }
    return "figure.mixed.cardio"
}

/// A sport's symbol, decorative: the sport is always named in text next to it.
struct SportIcon: View {
    let sport: String

    var body: some View {
        Image(systemName: sportIcon(sport)).accessibilityHidden(true)
    }
}
