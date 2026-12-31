import SwiftUI
import UIKit

/// The palette from packages/theme/tokens.css, as the Android client's KondisPalette has it. Each color
/// carries its light and dark value and follows the system appearance.
enum Palette {
    /// Orange fill for primary controls. Pair it with [onAccent], never with white.
    static let accent = Color(light: 0xF6821F, dark: 0xF6821F)
    static let onAccent = Color(light: 0x292725, dark: 0x292725)
    /// Orange that is dark (or light) enough for text, icons and links.
    static let accentText = Color(light: 0xA9430E, dark: 0xFFB16E)
    static let accentSoft = Color(light: 0xFFF0DF, dark: 0x3A2B20)
    static let text = Color(light: 0x292725, dark: 0xF5F2ED)
    static let textMuted = Color(light: 0x6B655E, dark: 0xAAA39A)
    static let page = Color(light: 0xF7F6F3, dark: 0x20201F)
    static let shell = Color(light: 0xFBFAF8, dark: 0x242321)
    static let surface = Color(light: 0xFFFFFF, dark: 0x292826)
    static let surfaceMuted = Color(light: 0xF0EEE9, dark: 0x242321)
    static let raised = Color(light: 0xFFFFFF, dark: 0x2D2B28)
    static let border = Color(light: 0xD8D4CE, dark: 0x46433F)
    static let borderStrong = Color(light: 0xAAA39A, dark: 0x81796F)
    static let success = Color(light: 0x28704A, dark: 0xA7E0B8)
    static let successSoft = Color(light: 0xE4F4E8, dark: 0x19382B)
    static let warning = Color(light: 0x914314, dark: 0xFFC18B)
    static let warningSoft = Color(light: 0xFFF0DF, dark: 0x412C20)
    static let danger = Color(light: 0x982F3B, dark: 0xFFB4B4)
    static let dangerSoft = Color(light: 0xFBE5E8, dark: 0x512227)
    static let dangerSolid = Color(light: 0xB52238, dark: 0xB52238)
    static let like = Color(light: 0x982F56, dark: 0xFFB3C7)
    static let route = Color(light: 0xA9430E, dark: 0xFFB16E)
    /// Map tiles stay light in dark mode, so routes drawn on a map use the light value.
    static let routeOnMap = Color(hex: 0xA9430E)
    static let medalGold = Color(light: 0x8A6300, dark: 0xFFD978)
    static let medalSilver = Color(light: 0x5D6866, dark: 0xC2CBC8)
    static let medalBronze = Color(light: 0x88502D, dark: 0xEDB383)
}

extension Color {
    /// `0xRRGGBB` as an sRGB colour. Nonisolated, so drawing code that runs off the main actor (a Canvas renderer)
    /// can use it.
    nonisolated init(hex: UInt32) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }

    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { @Sendable traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: 1
            )
        })
    }
}

/// Familjen Grotesk, the web's display and body face. Its figures are tabular, so live numbers hold still.
/// Sizes follow the Android client's KondisTypography and scale with Dynamic Type.
enum KondisFont {
    enum Weight: String {
        case regular = "FamiljenGrotesk-Regular"
        case medium = "FamiljenGrotesk-Medium"
        case semibold = "FamiljenGrotesk-SemiBold"
        case bold = "FamiljenGrotesk-Bold"
    }

    static func custom(_ size: CGFloat, _ weight: Weight = .regular, relativeTo style: Font.TextStyle = .body) -> Font {
        .custom(weight.rawValue, size: size, relativeTo: style)
    }

    static let displayLarge = custom(72, .semibold, relativeTo: .largeTitle)
    static let displayMedium = custom(44, .semibold, relativeTo: .largeTitle)
    static let displaySmall = custom(34, .semibold, relativeTo: .largeTitle)
    static let headlineLarge = custom(30, .semibold, relativeTo: .title)
    static let headlineMedium = custom(28, .semibold, relativeTo: .title)
    static let headlineSmall = custom(24, .semibold, relativeTo: .title2)
    static let titleLarge = custom(21, .semibold, relativeTo: .title3)
    static let titleMedium = custom(16, .semibold, relativeTo: .headline)
    static let titleSmall = custom(14, .semibold, relativeTo: .subheadline)
    static let bodyLarge = custom(15, .regular, relativeTo: .body)
    static let bodyMedium = custom(14, .regular, relativeTo: .body)
    static let bodySmall = custom(13, .regular, relativeTo: .footnote)
    static let labelLarge = custom(14, .medium, relativeTo: .callout)
    static let labelMedium = custom(13, .medium, relativeTo: .footnote)
    static let labelSmall = custom(12, .medium, relativeTo: .caption)
}

/// 7pt matches the web's --radius for controls; 10pt its --panel-radius.
enum Radius {
    static let control: CGFloat = 7
    static let panel: CGFloat = 10
    static let large: CGFloat = 14
    static let extraLarge: CGFloat = 18
}

/// The filled orange button of the web and Android clients.
struct KondisButtonStyle: ButtonStyle {
    var prominent = true
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(KondisFont.labelLarge)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.horizontal, 16)
            .foregroundStyle(prominent ? Palette.onAccent : Palette.text)
            .background(
                RoundedRectangle(cornerRadius: Radius.control)
                    .fill(prominent ? Palette.accent : Palette.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Radius.control)
                    .stroke(prominent ? Color.clear : Palette.border, lineWidth: 1)
            )
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.45)
    }
}

extension ButtonStyle where Self == KondisButtonStyle {
    static var kondis: KondisButtonStyle { KondisButtonStyle() }
    static var kondisSecondary: KondisButtonStyle { KondisButtonStyle(prominent: false) }
}

/// A one-point line in the border color, between rows and above the tab bar.
struct Hairline: View {
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        Rectangle().fill(Palette.border).frame(height: 1 / displayScale)
    }
}

/// The emoji logo next to the app name.
let kondisLogo = "😰"
