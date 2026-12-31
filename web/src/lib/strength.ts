import type { UnitSystem } from "#lib/units.ts";
import {
  addToBests,
  detectRecords,
  emptyBests,
  type DetectedRecord,
  type E1rmFormula,
  type ExerciseBests,
  type RecordSet,
} from "../../../server/src/strength/calc.ts";
import {
  DEFAULT_WARMUP_SCHEME,
  generateWarmups,
  type PlateStock,
  type WarmupStep,
} from "../../../server/src/strength/calc.ts";
import { loadPlates } from "../../../server/src/strength/calc.ts";

export {
  addToBests,
  detectRecords,
  emptyBests,
  loadPlates,
  setStats,
  summarizeWorkout,
  type PlateLoad,
  type PlateStock,
  type SetStats,
} from "../../../server/src/strength/calc.ts";

/* Competition plate colours (IWF). Small change plates are steel. */
export function plateColour(weightKg: number): {
  fill: string;
  edge: string;
  text: string;
} {
  if (weightKg >= 25)
    return { fill: "#C8312B", edge: "#8E1F1A", text: "#FFFFFF" };
  if (weightKg >= 20)
    return { fill: "#2459B8", edge: "#173C80", text: "#FFFFFF" };
  if (weightKg >= 15)
    return { fill: "#E5B323", edge: "#A87F10", text: "#202226" };
  if (weightKg >= 10)
    return { fill: "#2F8F4E", edge: "#1E6335", text: "#FFFFFF" };
  if (weightKg >= 5)
    return { fill: "#F2F2EE", edge: "#A9A9A2", text: "#202226" };
  if (weightKg >= 2.5)
    return { fill: "#3A3D42", edge: "#202226", text: "#FFFFFF" };
  return { fill: "#B9BDC3", edge: "#7D8289", text: "#202226" };
}

/* Plate height as a share of a 25 kg plate, and thickness in drawing units. */
/** A plate's diameter and thickness in millimetres. Plates of 10 kg and up are full size, 450 mm. */
export function plateShape(weightKg: number): {
  height: number;
  width: number;
} {
  if (weightKg >= 10) return { height: 450, width: weightKg >= 20 ? 68 : 54 };
  if (weightKg >= 5) return { height: 280, width: 44 };
  if (weightKg >= 2.5) return { height: 225, width: 34 };
  if (weightKg >= 1.25) return { height: 180, width: 29 };
  return { height: 150, width: 24 };
}

/**
The parts of a bar the plate drawing shows, in millimetres, from the IWF bar drawing. The 15 kg women's bar
(or a 35 lb one) has a shorter sleeve and a thinner shaft than the 20 kg men's bar; the collar is the same.
*/
export function barbellSpec(barKg: number): {
  sleeveLength: number;
  sleeveDiameter: number;
  shaftDiameter: number;
  collarWidth: number;
  collarDiameter: number;
} {
  const women = barKg < 17;
  return {
    sleeveLength: women ? 320 : 415,
    sleeveDiameter: 50,
    shaftDiameter: women ? 25 : 28,
    collarWidth: 30,
    collarDiameter: 110,
  };
}

export function formatKg(kg: number | null | undefined): string {
  if (kg == null) return "–";
  return Number.isInteger(kg) ? String(kg) : String(Math.round(kg * 100) / 100);
}

export type WeightUnit = "kg" | "lb";

export const KG_PER_LB = 0.45359237;

/** The weight unit that goes with the account's units. */
export const appWeightUnit = (unitSystem: UnitSystem): WeightUnit =>
  unitSystem === "imperial" ? "lb" : "kg";

/** Kilos as a number in [unit]. */
export const toUnit = (kg: number, unit: WeightUnit): number =>
  unit === "lb" ? kg / KG_PER_LB : kg;

/** A number in [unit] as kilos. */
export const fromUnit = (value: number, unit: WeightUnit): number =>
  unit === "lb" ? value * KG_PER_LB : value;

/** One step up or down in weight, in [unit]: the exercise's own step, or else what most gyms' plates allow. */
export const weightStep = (
  incrementKg: number | null | undefined,
  unit: WeightUnit,
): number =>
  incrementKg ? toUnit(incrementKg, unit) : unit === "lb" ? 5 : 2.5;

export function formatWeightIn(kg: number, unit: WeightUnit): string {
  return `${formatKg(toUnit(kg, unit))} ${unit}`;
}

export function formatStrengthWeight(
  kg: number,
  unitSystem: UnitSystem,
): string {
  return formatWeightIn(kg, appWeightUnit(unitSystem));
}

type UnitSet = { weightKg: number | null; enteredUnit: string };

/** Reads an entered unit from the API as a weight unit. */
export const asWeightUnit = (unit: string | null | undefined): WeightUnit =>
  unit === "lb" ? "lb" : "kg";

/**
The unit of the workout's last set with a weight, in block and set order, else [fallback]. A lifter who
switched one set to pounds in a US gym gets pounds on the next exercise too.
*/
export function workoutUnit(
  blocks: readonly { sets: readonly UnitSet[] }[],
  fallback: WeightUnit,
): WeightUnit {
  const sets = blocks.flatMap(({ sets }) => sets);
  const last = sets.findLast(({ weightKg }) => weightKg !== null);
  return last ? asWeightUnit(last.enteredUnit) : fallback;
}

/** The one unit every set with a weight was entered in, or undefined when they differ or none has a weight. */
export function sharedUnit(sets: Iterable<UnitSet>): WeightUnit | undefined {
  const units = new Set<WeightUnit>();
  for (const set of sets)
    if (set.weightKg !== null && set.weightKg > 0)
      units.add(asWeightUnit(set.enteredUnit));
  return units.size === 1 ? [...units][0] : undefined;
}

/** A pound bar for the kilo bar the lifter set: 20 kg is a 45 lb bar, 15 kg a 35 lb one. */
export const lbBar = (barKg: number): number =>
  Math.round(barKg / KG_PER_LB / 5) * 5;

/**
A US gym's plates, in pounds. Counts are whole plates, as in the kilo stock. The weightKg field holds
pounds here, as loadPlates works in any one unit.
*/
export const LB_PLATES: PlateStock[] = [
  { weightKg: 45, count: 8 },
  { weightKg: 35, count: 2 },
  { weightKg: 25, count: 2 },
  { weightKg: 10, count: 2 },
  { weightKg: 5, count: 2 },
  { weightKg: 2.5, count: 2 },
];

/**
The bar, plates and collars a set loads, all in [unit]. Pounds use a US gym's bar and plates rather than
the lifter's own kilo stock, which a US gym will not have.
*/
export function barIn(
  unit: WeightUnit,
  bar: { barKg: number; plates: PlateStock[]; collarKg: number },
): { weight: number; plates: PlateStock[]; collars: number } {
  return unit === "lb"
    ? { weight: lbBar(bar.barKg), plates: LB_PLATES, collars: 0 }
    : { weight: bar.barKg, plates: bar.plates, collars: bar.collarKg };
}

/** Pound plates, plenty of each, for drawing a set the way a US gym would have loaded it. */
export const LB_DRAWN_PLATES: PlateStock[] = [45, 35, 25, 10, 5, 2.5, 1.25].map(
  (weightKg) => ({ weightKg, count: 20 }),
);

// Each pound plate looks like the kilo plate it stands in for: a 45 lb plate is a blue 20, a 55 a red 25.
const LB_PLATE_LOOKS: Record<number, number> = {
  55: 25,
  45: 20,
  35: 15,
  25: 10,
  10: 5,
  5: 2.5,
  2.5: 1.25,
  1.25: 0.5,
};

/** The kilo plate whose size and colour a plate of [weight] in [unit] is drawn with. */
export const plateLooks = (weight: number, unit: WeightUnit): number =>
  unit === "lb" ? (LB_PLATE_LOOKS[weight] ?? fromUnit(weight, "lb")) : weight;

// Full competition sets of plates, so any weight a gym can load draws the way it was loaded.
const KG_DRAWN_PLATES: PlateStock[] = [
  25, 20, 15, 10, 5, 2.5, 2, 1.5, 1.25, 1, 0.5, 0.25,
].map((weightKg) => ({ weightKg, count: 20 }));

/** A plate on the sleeve, in millimetres from the inside of the collar; `looks` is the kilo plate it is drawn as. */
export type DrawnPlate = {
  x: number;
  width: number;
  height: number;
  looks: number;
};

/**
One end of a bar loaded to [kg], with the plates of [unit], heaviest first. `end` is where they stop and `short`
is what no plate can make up, in [unit]. Null when the weight is less than the bar.
*/
export function drawnLoad(
  kg: number,
  barKg: number,
  unit: WeightUnit,
): { plates: DrawnPlate[]; end: number; short: number } | null {
  const bar = unit === "lb" ? lbBar(barKg) : barKg;
  const weight = toUnit(kg, unit);
  if (weight < bar - 0.001) return null;
  const load = loadPlates(
    weight,
    bar,
    unit === "lb" ? LB_DRAWN_PLATES : KG_DRAWN_PLATES,
  );
  const gap = 3;
  let x = barbellSpec(barKg).collarWidth + gap;
  const plates = load.perSide.flatMap((plate) =>
    Array.from({ length: plate.count }, () => {
      const looks = plateLooks(plate.weightKg, unit);
      const drawn = { x, looks, ...plateShape(looks) };
      x += drawn.width + gap;
      return drawn;
    }),
  );
  return { plates, end: x, short: load.shortKg };
}

/** A plate a gym has, in the gym's unit. `count` is how many in all (null for no limit); `color` a picked `#rrggbb`. */
export type GymPlate = {
  weight: number;
  count: number | null;
  color: string | null;
};

/**
A gym's bars, plates and collar for the plate calculator, all in its unit, as StrengthLog's plate profiles.
A null name shows the app's own name for the unit. One gym per unit is active.
*/
export type Gym = {
  id: string;
  name: string | null;
  unit: WeightUnit;
  active: boolean;
  bars: number[];
  bar: number;
  plates: GymPlate[];
  collar: number;
  collarOn: boolean;
};

/** A plate count with no limit: more than any bar takes. */
const UNLIMITED_PLATES = 200;

/** The colours a plate can be given, as StrengthLog's palette: competition colours, then lighter ones. */
export const PLATE_PALETTE = [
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
];

/** A new gym in [unit] with the equipment StrengthLog starts a profile with, every plate without a limit. */
export function newGym(unit: WeightUnit, id: string, name: string | null): Gym {
  const pounds = unit === "lb";
  return {
    id,
    name,
    unit,
    active: false,
    bars: pounds
      ? [65, 52, 45, 44, 35, 25, 22, 17]
      : [30, 20, 15, 12, 10, 7.5, 2.5],
    bar: pounds ? 45 : 20,
    plates: (pounds
      ? [55, 45, 35, 25, 10, 5, 2.5]
      : [25, 20, 15, 10, 5, 2.5, 1.25]
    ).map((weight) => ({ weight, count: null, color: null })),
    collar: pounds ? 5.5 : 2.5,
    collarOn: false,
  };
}

/** The active gym in [unit], or the first one in it. */
export const activeGym = (
  gyms: readonly Gym[] | undefined,
  unit: WeightUnit,
): Gym | undefined =>
  gyms?.find((gym) => gym.unit === unit && gym.active) ??
  gyms?.find((gym) => gym.unit === unit);

/** The bar in [bars] nearest [weight], the heavier one on a tie. */
export function nearestBar(bars: readonly number[], weight: number): number {
  return bars.reduce(
    (best, bar) =>
      Math.abs(bar - weight) < Math.abs(best - weight) ||
      (Math.abs(bar - weight) === Math.abs(best - weight) && bar > best)
        ? bar
        : best,
    bars[0] ?? weight,
  );
}

/** A gym's plates as the stock loadPlates takes, a plate without a limit as plenty of them. */
export const gymStock = (gym: Gym): PlateStock[] =>
  gym.plates.map(({ weight, count }) => ({
    weightKg: weight,
    count: count ?? UNLIMITED_PLATES,
  }));

export type PlateKit = {
  unit: WeightUnit;
  /** The bar, in [unit]. */
  weight: number;
  plates: PlateStock[];
  /** One collar, in [unit], as loadPlates takes it; 0 when they are off. */
  collars: number;
  /** Picked colours by plate weight. */
  colours: Record<number, string>;
  gym?: Gym;
};

/**
What a set in [unit] is loaded with: the active gym of that unit, its bar unless the exercise has its own
(in kilos; a pound gym takes its bar nearest to it). Without gyms, as before them: the lifter's kilo stock,
or a US gym's bar and plates for pounds.
*/
export function gymKit(
  unit: WeightUnit,
  preferences: {
    barKg: number;
    collarKg: number;
    plates: PlateStock[];
    gyms?: readonly Gym[];
  },
  exerciseBarKg?: number | null,
): PlateKit {
  const gym = activeGym(preferences.gyms, unit);
  if (!gym) {
    const bar = barIn(unit, {
      ...preferences,
      barKg: exerciseBarKg ?? preferences.barKg,
    });
    return { unit, ...bar, colours: {} };
  }
  const weight =
    exerciseBarKg == null
      ? gym.bar
      : unit === "kg"
        ? exerciseBarKg
        : nearestBar(gym.bars, toUnit(exerciseBarKg, "lb"));
  return {
    unit,
    weight,
    plates: gymStock(gym),
    collars: gym.collarOn ? gym.collar : 0,
    colours: Object.fromEntries(
      gym.plates.flatMap(({ weight, color }) =>
        color ? [[weight, color]] : [],
      ),
    ),
    gym,
  };
}

const channel = (hex: string, at: number) =>
  Number.parseInt(hex.slice(at, at + 2), 16);

/**
How a plate of [weight] in [unit] is coloured: the colour the lifter picked, with a darker edge and text
that reads on it, else the usual colour of the kilo plate it stands in for.
*/
export function plateLook(
  weight: number,
  unit: WeightUnit,
  color?: string | null,
): { fill: string; edge: string; text: string } {
  if (!color || !/^#[\da-f]{6}$/i.test(color))
    return plateColour(plateLooks(weight, unit));
  const [r, g, b] = [1, 3, 5].map((at) => channel(color, at));
  const edge = `#${[r, g, b]
    .map((value) =>
      Math.round(value * 0.65)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
  const light = 0.299 * r + 0.587 * g + 0.114 * b > 150;
  return { fill: color, edge, text: light ? "#202226" : "#FFFFFF" };
}

/* An estimated max is only good to the nearest whole kilo or pound. */
export function formatStrengthEstimate(
  kg: number,
  unitSystem: UnitSystem | WeightUnit,
): string {
  const unit =
    unitSystem === "kg" || unitSystem === "lb"
      ? unitSystem
      : appWeightUnit(unitSystem);
  return `${Math.round(toUnit(kg, unit))} ${unit}`;
}

export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/* Fractional position after the last item, or between two neighbours. */
export function positionAfter(positions: readonly number[]): number {
  return positions.length === 0 ? 1 : Math.max(...positions) + 1;
}

export function elapsedSeconds(
  startedAt: string,
  pausedSeconds: number,
  pausedAt: string | null,
  now: number,
): number {
  const end = pausedAt ? new Date(pausedAt).getTime() : now;
  return Math.max(
    0,
    Math.round((end - new Date(startedAt).getTime()) / 1000) - pausedSeconds,
  );
}

export function uuid(): string {
  return crypto.randomUUID();
}

/**
Record state per set id, with the server's record rules. Done sets are judged in order against the
history and the done sets before them, as the server does on finish. An open set is shown as a pending
record, as StrengthLog shows PR before a set is done, when its values (or else its targets) beat the
history, every done set and the open sets above it. Four planned sets of 40 × 5 on a new lift then show PR
on the first one only.
*/
export function workoutRecordStates(
  blocks: readonly {
    exerciseId: string;
    sets: readonly {
      id: string;
      kind: string;
      failed: boolean;
      completedAt: string | null;
      weightKg: number | null;
      reps: number | null;
      targetWeightKg: number | null;
      targetReps: number | null;
    }[];
  }[],
  history: readonly (ExerciseBests & { exerciseId: string })[],
  formula: E1rmFormula,
): Map<string, SetRecordState> {
  const bests = new Map<string, ExerciseBests>(
    history.map(({ exerciseId, e1rm, heaviestKg, repsByWeight }) => [
      exerciseId,
      { e1rm, heaviestKg, repsByWeight },
    ]),
  );
  const states = new Map<string, SetRecordState>();
  for (const block of blocks) {
    const sets = block.sets.map((set) => ({
      id: set.id,
      done: set.completedAt !== null,
      lift: {
        kind: set.kind as RecordSet["kind"],
        failed: set.failed,
        completed: true,
        weightKg: set.weightKg ?? set.targetWeightKg,
        reps: set.reps ?? set.targetReps,
      } satisfies RecordSet,
    }));
    let best = bests.get(block.exerciseId) ?? emptyBests();
    for (const { id, lift } of sets.filter((set) => set.done)) {
      const records = detectRecords(best, lift, formula);
      if (records.length > 0) states.set(id, { records, pending: false });
      best = addToBests(best, lift, formula);
    }
    bests.set(block.exerciseId, best);
    for (const { id, lift } of sets.filter((set) => !set.done)) {
      const records = detectRecords(best, lift, formula);
      if (records.length > 0) states.set(id, { records, pending: true });
      best = addToBests(best, lift, formula);
    }
  }
  return states;
}

export type SetRecordState = { records: DetectedRecord[]; pending: boolean };

export type EffortScale = "rpe" | "rir";

type EffortSet = { rpe: number | null; rir: number | null };

/**
The scale a set's effort is shown and picked in: the one it was logged in, else the one used on another set of
the exercise, else the exercise's own setting, else RPE.
*/
export function effortScale(
  set: EffortSet,
  blockSets: readonly EffortSet[],
  preferred: string | null | undefined,
): EffortScale {
  if (set.rir !== null) return "rir";
  if (set.rpe !== null) return "rpe";
  if (blockSets.some(({ rir }) => rir !== null)) return "rir";
  if (blockSets.some(({ rpe }) => rpe !== null)) return "rpe";
  return preferred === "rir" ? "rir" : "rpe";
}

/** An RPE as lifters write it: 8, 8.5. */
export const formatRpe = (rpe: number): string =>
  String(Math.round(rpe * 10) / 10);

/**
The effort to show on a set in [scale]: what the lifter logged, else the target, read as RIR when the scale is
RIR. Null when there is neither.
*/
export function setEffort(
  set: EffortSet & { targetRpe?: number | null },
  scale: EffortScale,
): { scale: EffortScale; value: number; target: boolean } | null {
  if (set.rir !== null) return { scale: "rir", value: set.rir, target: false };
  if (set.rpe !== null) return { scale: "rpe", value: set.rpe, target: false };
  if (set.targetRpe == null) return null;
  return scale === "rir"
    ? {
        scale,
        value: Math.max(0, Math.round(10 - set.targetRpe)),
        target: true,
      }
    : { scale, value: set.targetRpe, target: true };
}

/** The target RPE an earlier set suggests: its RPE, or its RIR read as RPE. */
export const targetRpeFrom = (set: EffortSet): number | null =>
  set.rpe ?? (set.rir === null ? null : Math.max(1, 10 - set.rir));

export type WarmupPlan = {
  unit: WeightUnit;
  /** The working weight the warm-ups lead to, in [unit]. */
  working: number;
  /** Warm-up sets to add, weights in [unit]. */
  steps: { weight: number; reps: number }[];
};

/**
 * Warm-ups toward the exercise's first working set, in that set's unit, with the bar and plates the lifter loads
 * it with. A lift without a bar steps by its weight increment. Warm-ups already done stay, so the plan only
 * holds steps heavier than the heaviest of them. Null when the lift has no weighted working set to warm up to.
 */
export function planWarmups(
  sets: readonly {
    kind: string;
    weightKg: number | null;
    targetWeightKg: number | null;
    enteredUnit: string;
    completedAt: string | null;
  }[],
  exercise: {
    equipment: string;
    measure: string;
    preference?: {
      barKg: number | null;
      incrementKg: number | null;
      warmupScheme?: WarmupStep[] | null;
    } | null;
  },
  preferences: {
    barKg: number;
    collarKg: number;
    plates: PlateStock[];
    gyms?: readonly Gym[];
  },
): WarmupPlan | null {
  if (exercise.measure !== "weight_reps") return null;
  const first = sets.find(
    (set) =>
      set.kind === "working" && (set.weightKg ?? set.targetWeightKg ?? 0) > 0,
  );
  if (!first) return null;
  const unit = asWeightUnit(first.enteredUnit);
  const working = toUnit(first.weightKg ?? first.targetWeightKg ?? 0, unit);
  let bar = 0;
  let smallest: number;
  if (exercise.equipment === "barbell") {
    const kit = gymKit(unit, preferences, exercise.preference?.barKg);
    bar = kit.weight;
    const pairs = kit.plates
      .filter(({ weightKg, count }) => weightKg > 0 && count >= 2)
      .map(({ weightKg }) => weightKg);
    smallest =
      pairs.length > 0 ? Math.min(...pairs) : unit === "lb" ? 2.5 : 1.25;
  } else {
    smallest = weightStep(exercise.preference?.incrementKg, unit) / 2;
  }
  const heaviestDone = Math.max(
    0,
    ...sets
      .filter(
        ({ kind, completedAt, weightKg }) =>
          kind === "warmup" && completedAt !== null && weightKg !== null,
      )
      .map(({ weightKg }) => toUnit(weightKg!, unit)),
  );
  const steps = generateWarmups(
    working,
    bar,
    smallest,
    exercise.preference?.warmupScheme ?? DEFAULT_WARMUP_SCHEME,
  )
    .filter(({ weightKg }) => weightKg > heaviestDone + 1e-9)
    .map(({ weightKg, reps }) => ({ weight: weightKg, reps }));
  return steps.length > 0 ? { unit, working, steps } : null;
}

/** Where a lift from a workout sits in the viewer's best efforts: its row in the lift's history. */
export const liftHistoryHref = (
  exerciseId: string,
  activityId: string,
): string => `/best-efforts/strength/${exerciseId}#activity-${activityId}`;
