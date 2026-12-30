import KondisCore
import SwiftUI

/// What the record tab records: an activity with its route from GPS, or a strength workout.
enum RecordChoice {
    case gps, strength
}

/// The record tab. With nothing under way it asks what to record. A GPS recording that runs or waits for its
/// review keeps the GPS screen, and an open strength workout keeps the workout, whatever was chosen.
struct RecordHub: View {
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var navigator
    // Owned here rather than by the strength screen, so the tab knows a workout is open before it shows one.
    @State private var strength = StrengthModel()
    @State private var choice: RecordChoice?

    var body: some View {
        let gpsMode = app.recording.mode
        Group {
            // One branch for every GPS state, so starting a recording keeps the same screen and map.
            if gpsMode != .idle || choice == .gps {
                RecordView(onBack: gpsMode == .idle ? { backToChoice() } : nil)
            } else if strength.snapshot.document != nil || choice == .strength {
                TrainView(
                    model: strength,
                    onBack: backToChoice,
                    onActivity: { id in
                        choice = nil
                        navigator.push(.activity(id: id))
                    }
                )
            } else {
                RecordChooser { picked in
                    if picked == .gps { app.recording.prepareRecordScreen() }
                    choice = picked
                }
            }
        }
        // Not during a GPS recording, which hides all of this: iOS keeps the app running with the screen off
        // then, so the connection for its events would stay open for hours, and be retried without a network.
        .task(id: gpsMode.isActive) {
            if !gpsMode.isActive { await StrengthUI.attach(strength) }
        }
        // Coming back to the tab asks again, unless something is under way.
        .onChange(of: navigator.tab) { _, tab in
            if tab != .record { choice = nil }
        }
    }

    private func backToChoice() {
        choice = nil
    }
}

/// The two things to record, as large buttons.
private struct RecordChooser: View {
    let onChoose: (RecordChoice) -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                RecordChoiceButton(
                    systemImage: "location.north.line",
                    title: tr("record_gps_activity"),
                    hint: tr("record_gps_activity_hint")
                ) { onChoose(.gps) }
                    .accessibilityIdentifier("record-choose-gps")
                RecordChoiceButton(
                    systemImage: "dumbbell",
                    title: tr("record_strength"),
                    hint: tr("record_strength_hint")
                ) { onChoose(.strength) }
                    .accessibilityIdentifier("record-choose-strength")
            }
            .padding(16)
        }
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(tr("record"))
    }
}

private struct RecordChoiceButton: View {
    let systemImage: String
    let title: String
    let hint: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 16) {
                Image(systemName: systemImage)
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(Palette.accentText)
                    .frame(width: 56, height: 56)
                    .background(RoundedRectangle(cornerRadius: Radius.large).fill(Palette.accentSoft))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title)
                        .font(KondisFont.titleLarge)
                        .foregroundStyle(Palette.text)
                    Text(hint)
                        .font(KondisFont.bodyMedium)
                        .foregroundStyle(Palette.textMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.forward")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Palette.textMuted)
                    .accessibilityHidden(true)
            }
            .multilineTextAlignment(.leading)
            .padding(16)
            .frame(minHeight: 104)
            .background(RoundedRectangle(cornerRadius: Radius.extraLarge).fill(Palette.surface))
            .overlay(RoundedRectangle(cornerRadius: Radius.extraLarge).stroke(Palette.border, lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: Radius.extraLarge))
        }
        .buttonStyle(.plain)
    }
}
