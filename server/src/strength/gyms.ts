import type { PlateStock } from 'src/strength/calc';

export type GymUnit = 'kg' | 'lb';
/**
A plate a gym has, in the gym's unit. `count` is how many it owns in all (a side gets half); null is no limit.
`color` is a `#rrggbb` the lifter picked, or null for the usual colour of that weight.
*/
export type GymPlate = { weight: number; count: number | null; color: string | null };
/**
One gym's equipment, as a StrengthLog plate profile. Every weight is in `unit`. `bar` is the bar the
calculator starts on and is one of `bars`; `collar` is one collar's weight, counted only while `collarOn`.
A null `name` is shown as the app's own name for a gym in that unit. One gym per unit is `active`.
*/
export type Gym = {
  id: string;
  name: string | null;
  unit: GymUnit;
  active: boolean;
  bars: number[];
  bar: number;
  plates: GymPlate[];
  collar: number;
  collarOn: boolean;
};

/**
Ids for the two gyms every lifter starts with, so they keep their id before they are first saved.
*/
export const DEFAULT_KG_GYM_ID = '00000000-0000-4000-8000-00000000006b';
export const DEFAULT_LB_GYM_ID = '00000000-0000-4000-8000-00000000006c';

/**
StrengthLog's barbells: Olympic, women's, technique and the lighter bars a gym has about.
*/
export const DEFAULT_KG_BARS = [30, 20, 15, 12, 10, 7.5, 2.5];
/**
A US gym's bars, in pounds, as StrengthLog lists them.
*/
export const DEFAULT_LB_BARS = [65, 52, 45, 44, 35, 25, 22, 17];
/**
A US gym's plates, in pounds, with no limit on how many.
*/
export const DEFAULT_LB_PLATES: GymPlate[] = [55, 45, 35, 25, 10, 5, 2.5].map((weight) => ({
  weight,
  count: null,
  color: null,
}));

/**
A plate count with no limit, as the pair counts of `plates` record it: more than any bar takes.
*/
export const UNLIMITED_PLATES = 100;

const sortDescending = (values: number[]) => [...new Set(values)].sort((a, b) => b - a);

/**
The gyms a lifter has before saving any: their kilo setup from bar, collar and plates, and a US gym in pounds.
*/
export const defaultGyms = (barKg: number, collarKg: number, plates: readonly PlateStock[]): Gym[] => [
  {
    id: DEFAULT_KG_GYM_ID,
    name: null,
    unit: 'kg',
    active: true,
    bars: sortDescending([...DEFAULT_KG_BARS, barKg]),
    bar: barKg,
    plates: plates.map(({ weightKg, count }) => ({
      weight: weightKg,
      count: count >= UNLIMITED_PLATES ? null : count,
      color: null,
    })),
    collar: collarKg > 0 ? collarKg : 2.5,
    collarOn: collarKg > 0,
  },
  {
    id: DEFAULT_LB_GYM_ID,
    name: null,
    unit: 'lb',
    active: true,
    bars: DEFAULT_LB_BARS,
    bar: 45,
    plates: DEFAULT_LB_PLATES,
    collar: 5.5,
    collarOn: false,
  },
];

/**
Tidies gyms a client sent: bars sorted and holding the current bar, plates heaviest first with one entry per
weight, and exactly one active gym in each unit. A unit with no gym gets the default one back.
*/
export const normalizeGyms = (gyms: readonly Gym[], fallback: readonly Gym[]): Gym[] => {
  const seen = new Set<string>();
  const tidy = gyms
    .filter(({ id }) => !seen.has(id) && seen.add(id))
    .map((gym) => {
      const weights = new Set<number>();
      return {
        ...gym,
        bars: sortDescending([...gym.bars, gym.bar]),
        plates: gym.plates
          .filter(({ weight }) => !weights.has(weight) && weights.add(weight))
          .sort((a, b) => b.weight - a.weight),
      };
    });
  for (const unit of ['kg', 'lb'] as const) {
    if (tidy.every((gym) => gym.unit !== unit)) {
      tidy.push(...fallback.filter((gym) => gym.unit === unit).map((gym) => ({ ...gym })));
    }
    const ofUnit = tidy.filter((gym) => gym.unit === unit);
    const active = ofUnit.find((gym) => gym.active) ?? ofUnit[0];
    for (const gym of ofUnit) {
      gym.active = gym === active;
    }
  }
  return tidy;
};

/**
The active gym in a unit. `gyms` must be normalized, so there is one.
*/
export const activeGym = (gyms: readonly Gym[], unit: GymUnit): Gym =>
  gyms.find((gym) => gym.unit === unit && gym.active) ?? gyms.find((gym) => gym.unit === unit)!;

/**
The active kilo gym as bar, collar and plates, the fields older clients and the feed's drawings read.
*/
export const kiloSetup = (gyms: readonly Gym[]): { barKg: number; collarKg: number; plates: PlateStock[] } => {
  const gym = activeGym(gyms, 'kg');
  return {
    barKg: gym.bar,
    collarKg: gym.collarOn ? gym.collar : 0,
    plates: gym.plates.map(({ weight, count }) => ({ weightKg: weight, count: count ?? UNLIMITED_PLATES })),
  };
};

/**
Bar, collar or plates from a client that knows no gyms, applied to the active kilo gym. Colours stay with
their weight.
*/
export const withKiloSetup = (
  gyms: readonly Gym[],
  changes: { barKg?: number; collarKg?: number; plates?: readonly PlateStock[] },
): Gym[] =>
  gyms.map((gym) => {
    if (gym !== activeGym(gyms, 'kg')) {
      return gym;
    }
    const colors = new Map(gym.plates.map((plate) => [plate.weight, plate.color]));
    return {
      ...gym,
      ...(changes.barKg !== undefined && { bar: changes.barKg, bars: sortDescending([...gym.bars, changes.barKg]) }),
      ...(changes.collarKg !== undefined &&
        (changes.collarKg > 0 ? { collar: changes.collarKg, collarOn: true } : { collarOn: false })),
      ...(changes.plates && {
        plates: changes.plates.map(({ weightKg, count }) => ({
          weight: weightKg,
          count: count >= UNLIMITED_PLATES ? null : count,
          color: colors.get(weightKg) ?? null,
        })),
      }),
    };
  });
