import Foundation
import Testing
@testable import KondisCore

struct StrengthUnitsTests {
    private func workout(_ blocks: StrengthBlock...) -> StrengthWorkout {
        StrengthWorkout(id: "w", name: "Workout", status: "active", startedAt: "2026-12-15T10:00:00Z", blocks: blocks)
    }

    @Test func anEmptyWorkoutStartsInTheLiftersOwnUnits() {
        #expect(workoutUnit(workout(), "kg") == "kg")
        #expect(workoutUnit(workout(), "lb") == "lb")
    }

    @Test func newSetsFollowTheLastWeightedSetByPosition() {
        let later = StrengthBlock(id: "later", exerciseId: "bench", position: 2.0, sets: [
            StrengthSet(id: "b2", position: 2.0, weightKg: 60.0, enteredUnit: "lb"),
            StrengthSet(id: "b1", position: 1.0, weightKg: 60.0, enteredUnit: "kg"),
        ])
        let earlier = StrengthBlock(id: "earlier", exerciseId: "squat", position: 1.0, sets: [
            StrengthSet(id: "s1", position: 1.0, weightKg: 100.0),
        ])
        #expect(workoutUnit(workout(later, earlier), "kg") == "lb")
    }

    @Test func setsWithoutAWeightDoNotSetTheUnit() {
        let block = StrengthBlock(id: "b", exerciseId: "squat", position: 1.0, sets: [
            StrengthSet(id: "a", position: 1.0, weightKg: 100.0, enteredUnit: "lb"),
            StrengthSet(id: "b", position: 2.0, enteredUnit: "kg"),
        ])
        #expect(workoutUnit(workout(block), "kg") == "lb")
    }

    @Test func aKiloBarIsTheNearestFivePoundBar() {
        #expect(barInLb(20.0) == 45.0)
        #expect(barInLb(15.0) == 35.0)
        #expect(barInLb(10.0) == 20.0)
    }

    @Test func poundsLoadWithPoundPlatesOnAPoundBar() {
        let kit = plateKit(unit: "lb", exerciseBarKg: nil, preferences: StrengthPreferences())
        #expect(kit.bar == 45.0)

        // The US gym has no limit on any plate, so 90 lb a side is a 55 and a 35, as StrengthLog loads it.
        let load = kit.load(225 * KG_PER_LB)
        #expect(load.perSide == [PlateStock(55.0, 1), PlateStock(35.0, 1)])
        #expect(abs(load.totalKg - 225.0) < 1e-9)
        #expect(abs(load.shortKg) < 1e-9)

        let odd = kit.load(187.5 * KG_PER_LB)
        #expect(odd.perSide == [PlateStock(55.0, 1), PlateStock(10.0, 1), PlateStock(5.0, 1)])
        #expect(abs(odd.totalKg - 185.0) < 1e-9)
        #expect(abs(odd.shortKg - 2.5) < 1e-9)
    }

    @Test func poundPlatesAreDrawnAtTheirKiloSize() throws {
        let kit = plateKit(unit: "lb", exerciseBarKg: nil, preferences: StrengthPreferences())
        let drawn = kit.drawn(kit.load(135 * KG_PER_LB))
        #expect(drawn.perSide.count == 1)
        let plate = try #require(drawn.perSide.first)
        #expect(abs(plate.weightKg - 45 * KG_PER_LB) < 1e-9)
    }

    @Test func weightsPrintInTheUnitTheyWereLiftedIn() {
        #expect(weightIn(100.0, "kg") == "100 kg")
        #expect(weightIn(225 * KG_PER_LB, "lb") == "225 lb")
        #expect(sharedUnit(["kg", "lb"]) == nil)
        #expect(sharedUnit(["lb", "lb"]) == "lb")
    }
}
