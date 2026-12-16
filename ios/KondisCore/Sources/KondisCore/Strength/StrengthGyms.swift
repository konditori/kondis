import Foundation

/// The ids the server gives the two gyms every lifter starts with, before they are first saved.
public let DEFAULT_KG_GYM_ID = "00000000-0000-4000-8000-00000000006b"
public let DEFAULT_LB_GYM_ID = "00000000-0000-4000-8000-00000000006c"

/// A plate count with no limit, as the lifter's pair counts in `plates` record it: more than any bar takes.
public let UNLIMITED_PLATES = 100

/// StrengthLog's barbells, in kilos: Olympic, women's, technique and the lighter bars a gym has about.
public let KG_BARS: [Double] = [30.0, 20.0, 15.0, 12.0, 10.0, 7.5, 2.5]

/// A US gym's bars, in pounds, as StrengthLog lists them.
public let LB_BARS: [Double] = [65.0, 52.0, 45.0, 44.0, 35.0, 25.0, 22.0, 17.0]

private let KG_PLATES: [Double] = [25.0, 20.0, 15.0, 10.0, 5.0, 2.5, 1.25]
private let LB_PLATE_WEIGHTS: [Double] = [55.0, 45.0, 35.0, 25.0, 10.0, 5.0, 2.5]

/// The colours a plate can be given, as StrengthLog offers them: its plate colours and a few more.
public let PLATE_PALETTE = [
    "#B83A3A",
    "#1F5F99",
    "#D9B84A",
    "#3F7350",
    "#D7D9DC",
    "#1E1E1E",
    "#4A4A4A",
    "#3D8FD1",
    "#E8D36A",
    "#5FA26E",
    "#E07B2E",
    "#7A4FA3",
]

/// A new gym in `unit`, stocked as StrengthLog stocks a new profile: plenty of every usual plate.
public func newGym(_ unit: String, name: String? = nil, id: String = strengthId()) -> Gym {
    if unit == "lb" {
        return Gym(
            id: id,
            name: name,
            unit: "lb",
            active: false,
            bars: LB_BARS,
            bar: 45.0,
            plates: LB_PLATE_WEIGHTS.map { GymPlate($0) },
            collar: 5.5,
            collarOn: false
        )
    }
    return Gym(
        id: id,
        name: name,
        unit: "kg",
        active: false,
        bars: KG_BARS,
        bar: 20.0,
        plates: KG_PLATES.map { GymPlate($0) },
        collar: 2.5,
        collarOn: false
    )
}

extension StrengthPreferences {
    /// The gyms to load from. A workout cached before gyms, or a server that sent none, gets the two the server
    /// would derive: the lifter's kilo bar, collar and plates, and a US gym in pounds. Either way each unit has
    /// one active gym.
    public func gymList() -> [Gym] {
        var base = gyms
        if base.isEmpty {
            var pounds = newGym("lb", id: DEFAULT_LB_GYM_ID)
            pounds.active = true
            base = [
                Gym(
                    id: DEFAULT_KG_GYM_ID,
                    unit: "kg",
                    active: true,
                    bars: Array(Set(KG_BARS + [barKg])).sorted(by: >),
                    bar: barKg,
                    plates: plates.map { GymPlate($0.weightKg, $0.count < UNLIMITED_PLATES ? $0.count : nil) },
                    collar: collarKg > 0 ? collarKg : 2.5,
                    collarOn: collarKg > 0
                ),
                pounds,
            ]
        }
        let missing = ["kg", "lb"].filter { unit in !base.contains { $0.unit == unit } }.map { unit in
            var gym = newGym(unit, id: unit == "kg" ? DEFAULT_KG_GYM_ID : DEFAULT_LB_GYM_ID)
            gym.active = true
            return gym
        }
        let complete = base + missing
        return complete.map { gym in
            var marked = gym
            marked.active = gym.id == activeIn(complete, gym.unit).id
            return marked
        }
    }
}

private func activeIn(_ gyms: [Gym], _ unit: String) -> Gym {
    if let active = gyms.first(where: { $0.unit == unit && $0.active }) { return active }
    if let first = gyms.first(where: { $0.unit == unit }) { return first }
    // Only a list that skipped gymList() can lack a unit; load as a new gym of it would.
    var gym = newGym(unit, id: unit == "lb" ? DEFAULT_LB_GYM_ID : DEFAULT_KG_GYM_ID)
    gym.active = true
    return gym
}

extension [Gym] {
    /// The gym sets in `unit` load from.
    public func activeGym(_ unit: String) -> Gym { activeIn(self, unit == "lb" ? "lb" : "kg") }

    /// `gym` in place of the gym with its id, or added when it is new.
    public func withGym(_ gym: Gym) -> [Gym] {
        contains { $0.id == gym.id } ? map { $0.id == gym.id ? gym : $0 } : self + [gym]
    }

    /// `id` made the active gym of its unit.
    public func withActive(_ id: String) -> [Gym] {
        guard let unit = first(where: { $0.id == id })?.unit else { return self }
        return map { gym in
            guard gym.unit == unit else { return gym }
            var marked = gym
            marked.active = gym.id == id
            return marked
        }
    }

    /// The gyms without `id`, unless it is the last of its unit; the next of its unit takes over when it was
    /// active.
    public func withoutGym(_ id: String) -> [Gym]? {
        guard let gym = first(where: { $0.id == id }) else { return self }
        let rest = filter { $0.id != id }
        guard let next = rest.first(where: { $0.unit == gym.unit }) else { return nil }
        return gym.active ? rest.withActive(next.id) : rest
    }
}

/// The bar in `bars` closest to `weight`.
public func nearestBar(_ bars: [Double], _ weight: Double) -> Double? {
    bars.min { abs($0 - weight) < abs($1 - weight) }
}

/// The `PATCH strength/preferences` body that saves `gyms`. Every field is sent, nulls included: the server
/// takes a gym's name, a plate's count and its colour as null, never as missing.
public func gymsChange(_ gyms: [Gym]) -> [String: JSONValue] {
    func optional(_ value: Double?) -> JSONValue { value.map(JSONValue.number) ?? .null }
    func optional(_ value: String?) -> JSONValue { value.map(JSONValue.string) ?? .null }
    let list: [JSONValue] = gyms.map { gym in
        [
            "id": .string(gym.id),
            "name": optional(gym.name),
            "unit": .string(gym.unit),
            "active": .bool(gym.active),
            "bars": .array(gym.bars.map(JSONValue.number)),
            "bar": .number(gym.bar),
            "plates": .array(gym.plates.map { plate in
                [
                    "weight": .number(plate.weight),
                    "count": optional(plate.count.map(Double.init)),
                    "color": optional(plate.color),
                ]
            }),
            "collar": .number(gym.collar),
            "collarOn": .bool(gym.collarOn),
        ]
    }
    return ["gyms": .array(list)]
}
