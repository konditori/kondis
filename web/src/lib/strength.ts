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
import type { PlateStock } from "../../../server/src/strength/calc.ts";
export {
  addToBests,
  detectRecords,
  emptyBests,
  loadPlates,
  summarizeWorkout,
  type PlateLoad,
  type PlateStock,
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

// Each pound plate looks like the kilo plate it stands in for: a 45 lb plate is a blue 20.
const LB_PLATE_LOOKS: Record<number, number> = {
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
