import Foundation
import Testing
@testable import KondisCore

struct StrengthUIGlyphTests {
    @Test func noWeightDrawsNothing() {
        #expect(SetGlyphGeometry.drawing(weightKg: nil, equipment: "barbell", barKg: 20, heaviestKg: 100) == nil)
        #expect(SetGlyphGeometry.drawing(weightKg: 0, equipment: "barbell", barKg: 20, heaviestKg: 100) == nil)
    }

    @Test func dumbbell() {
        #expect(SetGlyphGeometry.drawing(weightKg: 20, equipment: "dumbbell", barKg: nil, heaviestKg: 20) == .dumbbell)
        #expect(SetGlyphDrawing.dumbbell.viewWidth == 520)
    }

    @Test func barbellLoadsPlatesAtRealThicknessOnTheWholeSleeve() throws {
        // 100 kg on a 20 kg bar: 25 + 15 a side.
        let drawing = try #require(SetGlyphGeometry.drawing(
            weightKg: 100, equipment: "barbell", barKg: 20, heaviestKg: 100
        ))
        guard case let .plates(width, plates) = drawing else {
            Issue.record("expected plates")
            return
        }
        #expect(plates.map(\.weightKg) == [25, 15])
        #expect(plates[0] == SetGlyphPlate(x: 33, width: 68, height: 450, weightKg: 25))
        #expect(plates[1] == SetGlyphPlate(x: 104, width: 54, height: 450, weightKg: 15))
        // The full 415 mm men's sleeve after the 30 mm collar.
        #expect(width == 445)
    }

    @Test func womensBarHasTheShorterSleeve() throws {
        let drawing = try #require(SetGlyphGeometry.drawing(
            weightKg: 15, equipment: "barbell", barKg: 15, heaviestKg: 15
        ))
        #expect(drawing == .plates(viewWidth: 350, plates: []))
    }

    @Test func aLoadWiderThanTheSleeveIsDrawnPastIt() throws {
        let drawing = try #require(SetGlyphGeometry.drawing(
            weightKg: 320, equipment: "barbell", barKg: 20, heaviestKg: 320
        ))
        guard case let .plates(width, plates) = drawing else {
            Issue.record("expected plates")
            return
        }
        #expect(plates.count == 6)
        let end = plates.last.map { $0.x + $0.width + 3 } ?? 0
        #expect(width == max(445, end + 40))
        #expect(width > 445)
    }

    @Test func poundSetsUsePoundPlatesThatLookLikeKiloPlates() throws {
        // 225 lb on a 45 lb bar: two 45s a side, each drawn as a blue 20.
        let drawing = try #require(SetGlyphGeometry.drawing(
            weightKg: 225 * 0.45359237, equipment: "barbell", barKg: 20, heaviestKg: 120, unit: "lb"
        ))
        guard case let .plates(_, plates) = drawing else {
            Issue.record("expected plates")
            return
        }
        #expect(plates.map(\.weightKg) == [20, 20])
        #expect(SetGlyphGeometry.plateLooks(10, unit: "lb") == 5)
        #expect(SetGlyphGeometry.plateLooks(20, unit: "kg") == 20)
    }

    @Test func unloadableOrBarlessWeightIsAColumn() {
        #expect(SetGlyphGeometry.drawing(weightKg: 50, equipment: "machine", barKg: nil, heaviestKg: 100)
            == .column(share: 0.5))
        #expect(SetGlyphGeometry.drawing(weightKg: 5, equipment: "machine", barKg: nil, heaviestKg: 100)
            == .column(share: 0.18))
        #expect(SetGlyphGeometry.drawing(weightKg: 5, equipment: "machine", barKg: nil, heaviestKg: 0)
            == .column(share: 1))
        // Lighter than the bar: a column.
        #expect(SetGlyphGeometry.drawing(weightKg: 10, equipment: "barbell", barKg: 20, heaviestKg: 20)
            == .column(share: 0.5))
        // 20.1 kg cannot be loaded from competition plates.
        #expect(SetGlyphGeometry.drawing(weightKg: 20.1, equipment: "barbell", barKg: 20, heaviestKg: 20.1)
            == .column(share: 1))
    }

    @Test func plateShapesAndColours() {
        #expect(SetGlyphGeometry.plateShape(20) == (450, 68))
        #expect(SetGlyphGeometry.plateShape(10) == (450, 54))
        #expect(SetGlyphGeometry.plateShape(5) == (280, 44))
        #expect(SetGlyphGeometry.plateShape(2.5) == (225, 34))
        #expect(SetGlyphGeometry.plateShape(1.25) == (180, 29))
        #expect(SetGlyphGeometry.plateShape(0.5) == (150, 24))
        #expect(SetGlyphGeometry.plateColours(25).fill == 0xC8312B)
        #expect(SetGlyphGeometry.plateColours(0.5).fill == 0xB9BDC3)
        #expect(SetGlyphGeometry.isBlackPlate(2.5))
        #expect(!SetGlyphGeometry.isBlackPlate(5))
    }

    @Test func heaviestRunKeepsOnlyTheTopWeight() {
        let run = SetRun.heaviest([(20, 5), (32.5, 3), (42.5, 4), (42.5, 4), (35, 8), (42.5, 3)])
        #expect(run == SetRun(weightKg: 42.5, reps: [4, 4, 3]))
        #expect(run.caption == "4, 4, 3")
        #expect(SetRun(weightKg: 75, reps: [5, 5, 5]).caption == "3×5")
        #expect(SetRun(weightKg: 80, reps: [3]).caption == "1×3")
        #expect(SetRun.heaviest([(nil, 10), (0, 8)]) == SetRun(weightKg: 0, reps: [10, 8]))
    }

    @Test func ordinals() {
        #expect(strengthOrdinal(1, language: "en") == "1st")
        #expect(strengthOrdinal(2, language: "en") == "2nd")
        #expect(strengthOrdinal(3, language: "en") == "3rd")
        #expect(strengthOrdinal(11, language: "en") == "11th")
        #expect(strengthOrdinal(22, language: "en") == "22nd")
        #expect(strengthOrdinal(1, language: "sv") == "1:a")
        #expect(strengthOrdinal(2, language: "sv") == "2:a")
        #expect(strengthOrdinal(3, language: "sv") == "3:e")
        #expect(strengthOrdinal(11, language: "sv") == "11:e")
        #expect(strengthOrdinal(21, language: "sv") == "21:a")
    }
}

struct StrengthUIPlateStackTests {
    @Test func emptyBarHasNoClip() {
        let stack = PlateStackGeometry(platesKg: [], barKg: 20, hasCollar: false)
        #expect(stack.total == 140 + 415)
        #expect(stack.parts.map(\.kind) == [.shaft, .sleeve, .collar])
        #expect(stack.parts[0].height == 28)
    }

    @Test func platesThenClipOrCollar() {
        let stack = PlateStackGeometry(platesKg: [20, 10], barKg: 15, hasCollar: true)
        #expect(stack.parts.map(\.kind) == [.shaft, .sleeve, .collar, .plate(0), .plate(1), .gymCollar])
        #expect(stack.parts[0].height == 25)
        #expect(stack.parts[3].x == 143)
        #expect(stack.parts[3].width == 68)
        #expect(stack.parts[4].x == 214)
        #expect(stack.parts[5].x == 271)
        #expect(stack.total == 140 + 320)
    }

    @Test func aFullBarRunsPastTheSleeve() {
        let stack = PlateStackGeometry(platesKg: Array(repeating: 25, count: 8), barKg: 20, hasCollar: false)
        // 143 + 8 × 71 = 711, then the clip and a margin.
        #expect(stack.total == 711 + 40 + 10)
        let fit = stack.fit(width: 761, height: 980)
        #expect(fit.scale == 1)
        #expect(fit.left == 0)
    }

    @Test func coloursParse() {
        #expect(PlateStackGeometry.parseColour("#B83A3A") == 0xB83A3A)
        #expect(PlateStackGeometry.parseColour("B83A3A") == nil)
        #expect(PlateStackGeometry.parseColour("#zz0000") == nil)
        #expect(PlateStackGeometry.iwfColour(20 * 0.45359237 / 0.45359237) == 0x2459B8)
        #expect(PlateStackGeometry.luminance(0xFFFFFF) > 0.99)
        #expect(PlateStackGeometry.luminance(0x000000) == 0)
    }
}

struct StrengthUIEntryTests {
    @Test func sanitize() {
        #expect(StrengthEntry.sanitize("102,5", allowsDecimal: true) == "102.5")
        #expect(StrengthEntry.sanitize("1.2.3", allowsDecimal: true) == nil)
        #expect(StrengthEntry.sanitize("1.5", allowsDecimal: false) == nil)
        #expect(StrengthEntry.sanitize("123456789", allowsDecimal: false) == nil)
        #expect(StrengthEntry.sanitize("12a", allowsDecimal: false) == nil)
        #expect(StrengthEntry.sanitize(".5", allowsDecimal: true) == "0.5")
        #expect(StrengthEntry.sanitize("", allowsDecimal: true) == "")
        #expect(StrengthEntry.number("2,5") == 2.5)
        #expect(StrengthEntry.number("") == nil)
    }

    @Test func restClock() throws {
        let now = try #require(KondisDate.parse("2026-01-01T10:00:00.000Z"))
        #expect(StrengthRestClock.remaining(restEndsAt: "2026-01-01T10:01:30.000Z", now: now) == 91)
        #expect(StrengthRestClock.remaining(restEndsAt: "2026-01-01T10:00:00.500Z", now: now) == 1)
        #expect(StrengthRestClock.remaining(restEndsAt: "2026-01-01T09:59:00.000Z", now: now) == 0)
        #expect(StrengthRestClock.remaining(restEndsAt: nil, now: now) == 0)
        #expect(StrengthRestClock.duration(
            restStartedAt: "2026-01-01T10:00:00.000Z", restEndsAt: "2026-01-01T10:02:00.000Z"
        ) == 120)
        #expect(StrengthRestClock.progress(remaining: 30, duration: 120) == 0.75)
        #expect(StrengthRestClock.progress(remaining: 30, duration: 0) == 0)
    }
}
