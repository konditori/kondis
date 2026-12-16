import Foundation

/// One end of the bar seen from the side, in millimetres to the IWF drawing: a short piece of the shaft, the
/// collar, then the sleeve at its full length (415 mm, or 320 mm on a 15 kg bar) with the plates and, when
/// there are any, a spring clip, or the gym's collar when it is on. The plate calculator and the keypad draw
/// it; plates are sized by their kilos and coloured by the app.
public struct PlateStackGeometry: Hashable, Sendable {
    public enum Kind: Hashable, Sendable {
        case shaft, sleeve, collar
        /// The plate at this index of the plates given.
        case plate(Int)
        /// The gym's collar, a heavy block that holds the plates whether there are any or not.
        case gymCollar
        /// A spring clip, on a bar with plates and no gym collar.
        case clip
    }

    public struct Part: Hashable, Sendable {
        public var kind: Kind
        public var x: Double
        public var width: Double
        public var height: Double
    }

    /// The drawing's height in millimetres, a little over a full-size plate.
    public static let viewHeight: Double = 490

    /// The drawing's width in millimetres.
    public var total: Double
    /// Back to front, in the order to draw them.
    public var parts: [Part]

    /// [platesKg] are the plates on one side, heaviest first, each in kilos; [barKg] the bar in kilos and
    /// [hasCollar] whether the gym's collar is on.
    public init(platesKg: [Double], barKg: Double, hasCollar: Bool) {
        let women = barKg <= 16
        let sleeveLength: Double = women ? 320 : 415
        let shaftDiameter: Double = women ? 25 : 28
        let shaft: Double = 110
        let collarWidth: Double = 30
        let gap: Double = 3
        let clip: Double = hasCollar ? 60 : 40
        let sleeveStart = shaft + collarWidth
        let platesEnd = sleeveStart + gap + platesKg.reduce(0) { $0 + Self.plateWidth($1) + gap }
        total = max(sleeveStart + sleeveLength, platesEnd + clip + 10)

        var parts = [
            Part(kind: .shaft, x: 0, width: shaft, height: shaftDiameter),
            Part(kind: .sleeve, x: sleeveStart, width: total - sleeveStart, height: 50),
            Part(kind: .collar, x: shaft, width: collarWidth, height: 110),
        ]
        var x = sleeveStart + gap
        for (index, kilos) in platesKg.enumerated() {
            let width = Self.plateWidth(kilos)
            parts.append(Part(kind: .plate(index), x: x, width: width, height: Self.plateDiameter(kilos)))
            x += width + gap
        }
        if hasCollar {
            parts.append(Part(kind: .gymCollar, x: x, width: clip, height: 120))
        } else if !platesKg.isEmpty {
            // An empty bar has nothing for a spring clip to hold.
            parts.append(Part(kind: .clip, x: x, width: clip, height: 88))
        }
        self.parts = parts
    }

    /// The scale and left edge that fit the drawing, centred, in a [width] × [height] box.
    public func fit(width: Double, height: Double) -> (scale: Double, left: Double) {
        let scale = min(width / total, height / Self.viewHeight)
        return (scale, (width - total * scale) / 2)
    }

    /// Plate thickness in millimetres, matching the web drawing. The thresholds sit a little under each
    /// weight, so a pound plate is sized as the kilo plate it is closest to.
    public static func plateWidth(_ weightKg: Double) -> Double {
        if weightKg >= 19 { return 68 }
        if weightKg >= 9.5 { return 54 }
        if weightKg >= 4.5 { return 44 }
        if weightKg >= 2.2 { return 34 }
        if weightKg >= 1.1 { return 29 }
        return 24
    }

    public static func plateDiameter(_ weightKg: Double) -> Double {
        if weightKg >= 9.5 { return 450 }
        if weightKg >= 4.5 { return 280 }
        if weightKg >= 2.2 { return 225 }
        if weightKg >= 1.1 { return 180 }
        return 150
    }

    /// The IWF colour of a plate of [weightKg] as `0xRRGGBB`, for a plate the lifter has not coloured.
    public static func iwfColour(_ weightKg: Double) -> UInt32 {
        if weightKg >= 24 { return 0xC8312B }
        if weightKg >= 19 { return 0x2459B8 }
        if weightKg >= 14 { return 0xE5B323 }
        if weightKg >= 9.5 { return 0x2F8F4E }
        if weightKg >= 4.5 { return 0xF2F2EE }
        if weightKg >= 2.2 { return 0x3A3D42 }
        return 0xA6ABB2
    }

    /// A `#rrggbb` the lifter picked as `0xRRGGBB`, or nil when it is not one.
    public static func parseColour(_ hex: String) -> UInt32? {
        var digits = Substring(hex.trimmingCharacters(in: .whitespaces))
        guard digits.first == "#" else { return nil }
        digits = digits.dropFirst()
        guard digits.count == 6, digits.allSatisfy(\.isHexDigit) else { return nil }
        return UInt32(digits, radix: 16)
    }

    /// Relative luminance of `0xRRGGBB`, 0 to 1, to pick dark or light text on a plate.
    public static func luminance(_ rgb: UInt32) -> Double {
        func channel(_ shift: UInt32) -> Double {
            let value = Double((rgb >> shift) & 0xFF) / 255
            return value <= 0.03928 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
    }
}
