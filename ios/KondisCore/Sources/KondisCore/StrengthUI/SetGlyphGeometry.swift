import Foundation

/// One set drawn the way it looked in the gym, as the web's SetGlyph draws it: the geometry only, in the
/// drawing's own units (millimetres of the IWF bar drawing), which the app scales to the glyph's height.
///
/// A barbell set is the loaded end of the bar, plates heaviest first, a dumbbell set is a dumbbell, and
/// anything else is a column as tall as its share of the lift's heaviest set. A set with no weight draws
/// nothing. A set in pounds is loaded with pound plates on a pound bar.
public enum SetGlyphDrawing: Hashable, Sendable {
    /// The whole sleeve with its plates, [viewWidth] wide.
    case plates(viewWidth: Double, plates: [SetGlyphPlate])
    case dumbbell
    /// A column [share] of the full height.
    case column(share: Double)

    public var viewWidth: Double {
        switch self {
        case let .plates(viewWidth, _): viewWidth
        case .dumbbell: 520
        case .column: 150
        }
    }
}

/// A plate on the sleeve: where it starts, how thick and tall it is, and the kilo plate it looks like.
public struct SetGlyphPlate: Hashable, Sendable {
    public var x: Double
    public var width: Double
    public var height: Double
    public var weightKg: Double

    public init(x: Double, width: Double, height: Double, weightKg: Double) {
        self.x = x
        self.width = width
        self.height = height
        self.weightKg = weightKg
    }
}

/// The parts of a bar the plate drawing shows, in millimetres, from the IWF bar drawing. The 15 kg women's
/// bar (or a 35 lb one) has a shorter sleeve and a thinner shaft than the 20 kg men's bar; the collar is the
/// same.
public struct BarbellSpec: Hashable, Sendable {
    public var sleeveLength: Double
    public var sleeveDiameter: Double
    public var shaftDiameter: Double
    public var collarWidth: Double
    public var collarDiameter: Double

    public init(barKg: Double) {
        let women = barKg < 17
        sleeveLength = women ? 320 : 415
        sleeveDiameter = 50
        shaftDiameter = women ? 25 : 28
        collarWidth = 30
        collarDiameter = 110
    }
}

/// An IWF plate colour as `0xRRGGBB`: the fill, and the rim drawn around it.
public struct PlateColours: Hashable, Sendable {
    public var fill: UInt32
    public var edge: UInt32
}

public enum SetGlyphGeometry {
    public static let viewHeight: Double = 470
    public static let mid: Double = viewHeight / 2
    // Drawn to the IWF bar drawing, plates and sleeve at their real size. The collar and sleeve are as thick
    // on the women's bar as on the men's.
    public static let spec = BarbellSpec(barKg: 20)
    public static let gap: Double = 3

    public static let steel: UInt32 = 0xA6ABB2
    public static let steelDark: UInt32 = 0x6C7178
    public static let iron: UInt32 = 0x4A4E55
    /// Iron, and the black change plate's rim, on a dark card, where the darker grey would vanish.
    public static let ironOnDark: UInt32 = 0x8A8F96

    /// Full competition sets of plates, so any weight a gym can load draws the way it was loaded.
    static let drawnPlates = [25, 20, 15, 10, 5, 2.5, 2, 1.5, 1.25, 1, 0.5, 0.25].map { PlateStock($0, 20) }
    /// A US gym's pound plates, for sets logged in pounds.
    static let drawnLbPlates = [45, 35, 25, 10, 5, 2.5, 1.25].map { PlateStock($0, 20) }

    // Each pound plate looks like the kilo plate it stands in for: a 45 lb plate is a blue 20, a 55 a red 25.
    private static let lbPlateLooks: [Int: Double] = [
        55000: 25, 45000: 20, 35000: 15, 25000: 10, 10000: 5, 5000: 2.5, 2500: 1.25, 1250: 0.5,
    ]

    /// The drawing for a set, or nil for a set with no weight.
    public static func drawing(
        weightKg: Double?,
        equipment: String?,
        barKg: Double?,
        heaviestKg: Double,
        unit: String = "kg"
    ) -> SetGlyphDrawing? {
        let kg = weightKg ?? 0
        guard kg > 0 else { return nil }
        if equipment == "dumbbell" { return .dumbbell }
        let pounds = unit == "lb"
        let bar = barKg.map { pounds ? barInLb($0) : $0 }
        let weight = pounds ? kg / KG_PER_LB : kg
        if let bar, weight >= bar - 0.001 {
            let load = loadPlates(weight, bar, pounds ? drawnLbPlates : drawnPlates)
            if load.shortKg < 0.001 {
                var x = spec.collarWidth + gap
                var plates: [SetGlyphPlate] = []
                for plate in load.perSide {
                    let looks = plateLooks(plate.weightKg, unit: unit)
                    let shape = plateShape(looks)
                    for _ in 0 ..< plate.count {
                        plates.append(SetGlyphPlate(x: x, width: shape.width, height: shape.height, weightKg: looks))
                        x += shape.width + gap
                    }
                }
                // The whole sleeve, so every set of a lift is drawn on the same bar; a load too wide for it
                // still gets drawn, past the end.
                let width = max(spec.collarWidth + BarbellSpec(barKg: barKg ?? 20).sleeveLength, x + 40)
                return .plates(viewWidth: width, plates: plates)
            }
        }
        return .column(share: heaviestKg > 0 ? max(0.18, kg / heaviestKg) : 1)
    }

    /// The kilo plate whose size and colour a plate of [weight] in [unit] is drawn with.
    public static func plateLooks(_ weight: Double, unit: String) -> Double {
        guard unit == "lb" else { return weight }
        return lbPlateLooks[grams(weight)] ?? weight * KG_PER_LB
    }

    /// A plate's diameter (height) and thickness (width) in millimetres. Plates of 10 kg and up are full
    /// size, 450 mm.
    public static func plateShape(_ weightKg: Double) -> (height: Double, width: Double) {
        if weightKg >= 10 { return (450, weightKg >= 20 ? 68 : 54) }
        if weightKg >= 5 { return (280, 44) }
        if weightKg >= 2.5 { return (225, 34) }
        if weightKg >= 1.25 { return (180, 29) }
        return (150, 24)
    }

    /// Competition plate colours (IWF). Small change plates are steel.
    public static func plateColours(_ weightKg: Double) -> PlateColours {
        if weightKg >= 25 { return PlateColours(fill: 0xC8312B, edge: 0x8E1F1A) }
        if weightKg >= 20 { return PlateColours(fill: 0x2459B8, edge: 0x173C80) }
        if weightKg >= 15 { return PlateColours(fill: 0xE5B323, edge: 0xA87F10) }
        if weightKg >= 10 { return PlateColours(fill: 0x2F8F4E, edge: 0x1E6335) }
        if weightKg >= 5 { return PlateColours(fill: 0xF2F2EE, edge: 0xA9A9A2) }
        if weightKg >= 2.5 { return PlateColours(fill: 0x3A3D42, edge: 0x202226) }
        return PlateColours(fill: 0xB9BDC3, edge: 0x7D8289)
    }

    /// Whether [weightKg] is the black change plate, whose rim needs lightening on a dark card.
    public static func isBlackPlate(_ weightKg: Double) -> Bool { weightKg >= 2.5 && weightKg < 5 }

    static func grams(_ kg: Double) -> Int { Int((kg * 1000).rounded()) }
}

/// Neighbouring sets at the same weight, so 3 × 5 at 75 kg is one drawing rather than three.
public struct SetRun: Hashable, Sendable {
    public var weightKg: Double
    public var reps: [Int]

    public init(weightKg: Double, reps: [Int]) {
        self.weightKg = weightKg
        self.reps = reps
    }

    /// The runs of [sets], each a weight (nil for none) and its reps, in order.
    public static func runs(_ sets: [(weightKg: Double?, reps: Int)]) -> [SetRun] {
        var runs: [SetRun] = []
        for set in sets {
            let weight = set.weightKg ?? 0
            if let last = runs.last, SetGlyphGeometry.grams(last.weightKg) == SetGlyphGeometry.grams(weight) {
                runs[runs.count - 1].reps.append(set.reps)
            } else {
                runs.append(SetRun(weightKg: weight, reps: [set.reps]))
            }
        }
        return runs
    }

    /// "3×5" for equal reps, a lone set included as "1×5", else "5, 5, 4".
    public var caption: String {
        if !reps.isEmpty, reps.allSatisfy({ $0 == reps[0] }) { return "\(reps.count)×\(reps[0])" }
        return reps.map(String.init).joined(separator: ", ")
    }
}

/// "2nd" or "2:a", as the web writes a rank, for an app language code such as "en" or "sv".
public func strengthOrdinal(_ value: Int, language: String) -> String {
    let lastTwo = value % 100
    if language == "sv" {
        return "\(value):" + (lastTwo != 11 && lastTwo != 12 && (1 ... 2).contains(value % 10) ? "a" : "e")
    }
    let suffix = if (11 ... 13).contains(lastTwo) {
        "th"
    } else if value % 10 == 1 {
        "st"
    } else if value % 10 == 2 {
        "nd"
    } else if value % 10 == 3 {
        "rd"
    } else {
        "th"
    }
    return "\(value)\(suffix)"
}
