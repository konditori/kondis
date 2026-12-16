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
    var onClick: (() -> Void)?
    @ViewBuilder var content: Content

    init(onClick: (() -> Void)? = nil, @ViewBuilder content: () -> Content) {
        self.onClick = onClick
        self.content = content()
    }

    var body: some View {
        if let onClick {
            Button(action: onClick) { panel }.buttonStyle(.plain)
        } else {
            panel
        }
    }

    private var panel: some View {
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

/// Filled orange button with dark text, as on the web. Use one per screen.
struct KondisButton<Label: View>: View {
    var onClick: () -> Void
    var enabled = true
    @ViewBuilder var content: Label

    init(onClick: @escaping () -> Void, enabled: Bool = true, @ViewBuilder content: () -> Label) {
        self.onClick = onClick
        self.enabled = enabled
        self.content = content()
    }

    var body: some View {
        Button(action: onClick) { content }.buttonStyle(.kondis).disabled(!enabled)
    }
}

/// Secondary action: surface fill, one-point border, body-colored text.
struct KondisOutlinedButton<Label: View>: View {
    var onClick: () -> Void
    var enabled = true
    @ViewBuilder var content: Label

    init(onClick: @escaping () -> Void, enabled: Bool = true, @ViewBuilder content: () -> Label) {
        self.onClick = onClick
        self.enabled = enabled
        self.content = content()
    }

    var body: some View {
        Button(action: onClick) { content }.buttonStyle(.kondisSecondary).disabled(!enabled)
    }
}

/// Borderless action in the body text color. The tint, the readable orange, suits a lone link but turns a
/// screen of tappable values and list rows orange.
struct KondisTextButton<Label: View>: View {
    var onClick: () -> Void
    var enabled = true
    @ViewBuilder var content: Label

    init(onClick: @escaping () -> Void, enabled: Bool = true, @ViewBuilder content: () -> Label) {
        self.onClick = onClick
        self.enabled = enabled
        self.content = content()
    }

    var body: some View {
        Button(action: onClick) { content }
            .buttonStyle(.borderless)
            .foregroundStyle(enabled ? Palette.text : Palette.textMuted)
            .disabled(!enabled)
    }
}

/// A header on the page color, separated from scrolling content by a hairline, for the rare screen that does
/// not use the navigation bar (the Android client's KondisTopBar). Screens in a navigation stack use
/// `.navigationTitle` and the system back button instead.
struct KondisTopBar<Actions: View>: View {
    let title: String
    @ViewBuilder @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Text(title)
                    .font(KondisFont.custom(18, .semibold, relativeTo: .headline))
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                actions
            }
            .padding(.leading, 20)
            .padding(.trailing, 4)
            .frame(minHeight: 56)
            Hairline()
        }
        .background(Palette.page)
    }
}

extension KondisTopBar where Actions == EmptyView {
    init(title: String) {
        self.init(title: title) { EmptyView() }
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

    init(stats: [StatItem], valueSize: CGFloat = 26, horizontalPadding: CGFloat = 16, edgePadding: CGFloat? = nil) {
        self.stats = stats
        self.valueSize = valueSize
        self.horizontalPadding = horizontalPadding
        self.edgePadding = edgePadding
    }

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

    init(stat: StatItem, valueSize: CGFloat = 26) {
        self.stat = stat
        self.valueSize = valueSize
    }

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

/// Small bordered label for activity tags, matching the web's tag chip.
struct TagChip: View {
    let text: String

    init(text: String) { self.text = text }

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

    init(name: String?, size: CGFloat = 44) {
        self.name = name
        self.size = size
    }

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
