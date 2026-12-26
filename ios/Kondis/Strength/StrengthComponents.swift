import KondisCore
import SwiftUI

/// A comment under an exercise or a set: muted, after a note mark, as StrengthLog shows them.
struct CommentLine: View {
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "text.alignleft")
                .font(.system(size: 13))
                .accessibilityHidden(true)
            Text(verbatim: text)
                .font(KondisFont.bodyMedium)
        }
        .foregroundStyle(Palette.textMuted)
    }
}

/// A text button in the accent colour, as the Android client's KondisTextButton.
struct StrengthTextButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(KondisFont.labelLarge)
            .foregroundStyle(isEnabled ? Palette.accentText : Palette.textMuted)
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}

extension ButtonStyle where Self == StrengthTextButtonStyle {
    static var strengthText: StrengthTextButtonStyle { StrengthTextButtonStyle() }
}

/// One of a few choices in a row, as a segmented control.
struct StrengthChoice<Option: Hashable>: View {
    let options: [Option]
    let selected: Option
    let label: (Option) -> String
    let onSelect: (Option) -> Void
    var accessibilityLabel: String?

    var body: some View {
        Picker(
            accessibilityLabel ?? "",
            selection: Binding(get: { selected }, set: { if $0 != selected { onSelect($0) } })
        ) {
            ForEach(options, id: \.self) { option in
                Text(verbatim: label(option)).tag(option)
            }
        }
        .pickerStyle(.segmented)
    }
}

/// A logged effort as lifters write it, "@8" or "2 RIR"; nil when none is logged.
func effortText(rpe: Double?, rir: Int?) -> String? {
    if let rir { return tr("strength_rir_value", String(rir)) }
    if let rpe { return tr("strength_rpe_value", weightText(rpe)) }
    return nil
}

/// A target RPE on the set's scale: "@8", or "2 RIR" for a lifter who rates in reps in reserve.
func targetEffortText(_ targetRpe: Double, scale: String) -> String {
    scale == "rir"
        ? tr("strength_rir_value", weightText(max(0, 10 - targetRpe)))
        : tr("strength_rpe_value", weightText(targetRpe))
}

extension View {
    /// A row of an exercise card in the workout list: on the card's surface, without separators.
    func strengthCardRow(top: CGFloat = 0, bottom: CGFloat = 0) -> some View {
        listRowBackground(Palette.surface)
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: top, leading: 10, bottom: bottom, trailing: 10))
    }
}
