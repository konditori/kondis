import KondisCore
import SwiftUI

// The Android client's KondisComponents.kt: the web's flat panel, buttons, stat strip, tag chip and avatar.
// `Hairline` and `kondisLogo` live in Theme/Theme.swift.

/// A one-point vertical line in the border color, between stat cells.
struct VerticalHairline: View {
    @Environment(\.displayScale) private var scale

    var body: some View {
        Rectangle().fill(Palette.border).frame(width: 1 / max(scale, 1))
    }
}

/// The web's panel: a flat surface with a one-point border and a 10pt radius. It never carries a shadow, and
/// panels are not nested inside each other.
struct KondisPanel<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .kondisPanelBackground()
    }
}

extension View {
    /// The panel's surface, border and radius around any content.
    func kondisPanelBackground() -> some View {
        background(RoundedRectangle(cornerRadius: Radius.panel).fill(Palette.surface))
            .clipShape(RoundedRectangle(cornerRadius: Radius.panel))
            .overlay(RoundedRectangle(cornerRadius: Radius.panel).strokeBorder(Palette.border, lineWidth: 1))
    }
}

/// A row of figures split by hairlines: label on top, number below with its unit in the muted color.
/// Formatted values such as "6.80 km" are split at the last space.
struct StatStrip: View {
    let stats: [StatItem]
    var valueSize: CGFloat = 26
    var horizontalPadding: CGFloat = 16
    /// Padding at the outer ends of the strip, for strips that align with text above them. Defaults to
    /// [horizontalPadding].
    var edgePadding: CGFloat?

    var body: some View {
        let edge = edgePadding ?? horizontalPadding
        HStack(spacing: 0) {
            ForEach(Array(stats.enumerated()), id: \.offset) { index, stat in
                if index > 0 { VerticalHairline() }
                StatCell(stat: stat, valueSize: valueSize)
                    .padding(.leading, index == 0 ? edge : horizontalPadding)
                    .padding(.trailing, index == stats.count - 1 ? edge : horizontalPadding)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct StatCell: View {
    let stat: StatItem
    var valueSize: CGFloat = 26

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(stat.label)
                .font(KondisFont.labelMedium)
                .foregroundStyle(Palette.textMuted)
                .lineLimit(1)
            Text(valueText)
                .font(KondisFont.custom(valueSize, .semibold, relativeTo: .title))
                .foregroundStyle(Palette.text)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .accessibilityElement(children: .combine)
    }

    private var valueText: AttributedString {
        let parts = splitUnit(stat.value)
        var text = AttributedString(parts.number)
        if let unit = parts.unit {
            var suffix = AttributedString(" \(unit)")
            suffix.foregroundColor = Palette.textMuted
            suffix.font = KondisFont.custom(14, .medium, relativeTo: .footnote)
            text.append(suffix)
        }
        return text
    }
}

/// A label over a figure whose unit is set smaller and muted: "Fastest 5 km" over "24:13".
struct FigureCell: View {
    let label: String
    let number: String
    let unit: String?
    var caption: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: label)
                .font(KondisFont.labelMedium)
                .foregroundStyle(Palette.textMuted)
                .lineLimit(1)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(verbatim: number)
                    .font(KondisFont.custom(22, .semibold, relativeTo: .title2))
                    .foregroundStyle(Palette.text)
                if let unit {
                    Text(verbatim: unit)
                        .font(KondisFont.labelLarge)
                        .foregroundStyle(Palette.textMuted)
                }
            }
            .lineLimit(1)
            if let caption {
                Text(verbatim: caption)
                    .font(KondisFont.labelSmall)
                    .foregroundStyle(Palette.textMuted)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Small bordered label for activity tags, matching the web's tag chip.
struct TagChip: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(KondisFont.labelSmall)
            .foregroundStyle(Palette.textMuted)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(RoundedRectangle(cornerRadius: 4).fill(Palette.surface))
            .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Palette.border, lineWidth: 1))
    }
}

/// A circle with the person's initials, used until (or instead of) a profile photo.
struct InitialAvatar: View {
    let name: String?
    var size: CGFloat = 44

    var body: some View {
        let letters = initials(of: name)
        Circle()
            .fill(Palette.accentText)
            .frame(width: size, height: size)
            .overlay {
                Text(verbatim: letters)
                    .font(.system(size: size * (letters.count > 1 ? 0.36 : 0.42), weight: .semibold))
                    .foregroundStyle(Palette.page)
            }
            .accessibilityHidden(true)
    }
}
