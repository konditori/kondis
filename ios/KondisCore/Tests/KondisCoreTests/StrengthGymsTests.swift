import Foundation
import Testing
@testable import KondisCore

struct StrengthGymsTests {
    private let kilos: Gym = {
        var gym = newGym("kg", name: "Home", id: "home")
        gym.active = true
        return gym
    }()

    private let travel: Gym = {
        var gym = newGym("lb", name: "Hotel", id: "hotel")
        gym.active = true
        return gym
    }()

    private let other = newGym("lb", name: "Box", id: "box")

    @Test func aWorkoutCachedBeforeGymsGetsTheGymsTheServerWouldDerive() {
        let gyms = StrengthPreferences(barKg: 15.0, collarKg: 2.5, plates: [PlateStock(25.0, 100)]).gymList()
        let kilo = gyms.activeGym("kg")
        #expect(kilo.id == DEFAULT_KG_GYM_ID)
        #expect(kilo.bar == 15.0)
        #expect(kilo.bars.contains(15.0))
        #expect(kilo.collarOn)
        #expect(kilo.plates == [GymPlate(25.0, nil)])
        #expect(gyms.activeGym("lb").id == DEFAULT_LB_GYM_ID)
        #expect(gyms.activeGym("lb").bar == 45.0)
    }

    @Test func setsLoadFromTheActiveGymOfTheirUnit() {
        var box = other
        box.bar = 35.0
        let preferences = StrengthPreferences(gyms: [kilos, travel, box])
        #expect(preferences.gymList().activeGym("kg").id == "home")
        #expect(plateKit(unit: "lb", exerciseBarKg: nil, preferences: preferences).bar == 45.0)

        var switched = preferences
        switched.gyms = preferences.gyms.withActive("box")
        #expect(plateKit(unit: "lb", exerciseBarKg: nil, preferences: switched).bar == 35.0)
        #expect(switched.gymList().activeGym("kg").id == "home")
    }

    @Test func unlimitedPlatesHaveNoCapAndCountedOnesDo() {
        let unlimited = gymKit(kilos)
        #expect(unlimited.load(300.0).perSide == [PlateStock(25.0, 5), PlateStock(15.0, 1)])

        var counted = kilos
        counted.plates = [GymPlate(25.0, 2)]
        let load = gymKit(counted).load(300.0)
        #expect(load.perSide == [PlateStock(25.0, 1)])
        #expect(abs(load.shortKg - 230.0) < 1e-9)
    }

    @Test func theCollarCountsOnlyWhileItIsOn() {
        #expect(gymKit(kilos).collar == 0.0)
        var collared = kilos
        collared.collarOn = true
        let on = gymKit(collared)
        #expect(on.collar == 2.5)
        #expect(on.load(75.0).perSide == [PlateStock(25.0, 1)])
    }

    @Test func aPlateKeepsTheColourTheLifterGaveIt() {
        var coloured = kilos
        coloured.plates = [GymPlate(25.0, nil, "#123456"), GymPlate(20.0)]
        let kit = gymKit(coloured)
        #expect(kit.colour(25.0) == "#123456")
        #expect(kit.colour(20.0) == nil)
    }

    @Test func anExerciseBarWinsAndBecomesTheNearestPoundBar() {
        let preferences = StrengthPreferences(gyms: [kilos, travel])
        #expect(plateKit(unit: "kg", exerciseBarKg: 15.0, preferences: preferences).bar == 15.0)
        // 15 kg is 33 lb: the US gym's 35 lb bar is the nearest it has.
        #expect(plateKit(unit: "lb", exerciseBarKg: 15.0, preferences: preferences).bar == 35.0)
    }

    @Test func theLastGymOfAUnitStaysAndAnotherTakesOverWhenTheActiveOneGoes() throws {
        let gyms = [kilos, travel, other]
        #expect(gyms.withoutGym("home") == nil)
        let left = try #require(gyms.withoutGym("hotel"))
        #expect(left.activeGym("lb").id == "box")
        #expect(left.first { $0.id == "box" }?.active == true)
    }
}

extension StrengthGymsTests {
    @Test func savedGymsSendTheirNullsExplicitly() throws {
        let change = gymsChange([other])
        let gym = try #require(change["gyms"].flatMap { if case let .array(list) = $0 { list.first } else { nil } })
        #expect(gym["name"] == "Box")
        #expect(gym["bar"] == 45.0)
        let plate = try #require(gym["plates"].flatMap { if case let .array(list) = $0 { list.first } else { nil } })
        #expect(plate["count"] == .null)
        #expect(plate["color"] == .null)
        #expect(plate["weight"] == 55.0)
    }
}
