/**
 * Strength calculations shared by the API, the web app and (ported) the Android app.
 * Every case in `fixtures.json` must pass in each implementation.
 */

export type E1rmFormula = 'epley' | 'brzycki';
export type SetKind = 'warmup' | 'working' | 'drop';
export type RecordKind = 'e1rm' | 'heaviest' | 'reps_at_weight';

/**
Estimates above this many reps drift too far to count as records.
*/
export const MAX_E1RM_REPS = 12;

const GRAMS = 1000;
const toGrams = (kg: number): number => Math.round(kg * GRAMS);
const fromGrams = (grams: number): number => grams / GRAMS;
const round = (value: number, places = 2): number => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

export const estimateOneRepMax = (weightKg: number, reps: number, formula: E1rmFormula = 'epley'): number | null => {
  if (!(weightKg > 0) || !Number.isSafeInteger(reps) || reps < 1 || reps > MAX_E1RM_REPS) {
    return null;
  }
  if (reps === 1) {
    return weightKg;
  }
  const estimate = formula === 'brzycki' ? (weightKg * 36) / (37 - reps) : weightKg * (1 + reps / 30);
  return round(estimate);
};

export type RecordSet = {
  weightKg: number | null;
  reps: number | null;
  kind: SetKind;
  failed: boolean;
  completed: boolean;
};

/**
Best lifts for one exercise. `repsByWeight` keeps the most reps done at each weight.
*/
export type ExerciseBests = {
  e1rm: number | null;
  heaviestKg: number | null;
  repsByWeight: { weightKg: number; reps: number }[];
};

export type DetectedRecord = {
  kind: RecordKind;
  value: number;
  previousValue: number | null;
};

export const emptyBests = (): ExerciseBests => ({ e1rm: null, heaviestKg: null, repsByWeight: [] });

export const countsForRecords = (set: RecordSet): set is RecordSet & { weightKg: number; reps: number } =>
  set.completed &&
  set.kind === 'working' &&
  !set.failed &&
  set.weightKg !== null &&
  set.weightKg > 0 &&
  set.reps !== null &&
  set.reps > 0;

const mostRepsAtOrAbove = (bests: ExerciseBests, weightKg: number): number | null => {
  const grams = toGrams(weightKg);
  let most: number | null = null;
  for (const entry of bests.repsByWeight) {
    if (toGrams(entry.weightKg) >= grams && (most === null || entry.reps > most)) {
      most = entry.reps;
    }
  }
  return most;
};

/**
Folds one set into the bests, keeping `repsByWeight` as a frontier where heavier never has fewer reps.
*/
export const addToBests = (bests: ExerciseBests, set: RecordSet, formula: E1rmFormula = 'epley'): ExerciseBests => {
  if (!countsForRecords(set)) {
    return bests;
  }
  const e1rm = estimateOneRepMax(set.weightKg, set.reps, formula);
  const dominated = (mostRepsAtOrAbove(bests, set.weightKg) ?? 0) >= set.reps;
  const grams = toGrams(set.weightKg);
  const repsByWeight = dominated
    ? bests.repsByWeight
    : [
        ...bests.repsByWeight.filter((entry) => !(toGrams(entry.weightKg) <= grams && entry.reps <= set.reps)),
        { weightKg: set.weightKg, reps: set.reps },
      ].sort((a, b) => a.weightKg - b.weightKg);
  return {
    e1rm: e1rm !== null && (bests.e1rm === null || e1rm > bests.e1rm) ? e1rm : bests.e1rm,
    heaviestKg: bests.heaviestKg === null || set.weightKg > bests.heaviestKg ? set.weightKg : bests.heaviestKg,
    repsByWeight,
  };
};

/**
 * Records a set sets against the bests before it. With no history the first set is a record, as in
 * StrengthLog: it holds the best e1RM and the heaviest weight, with no previous value.
 */
export const detectRecords = (
  bests: ExerciseBests,
  set: RecordSet,
  formula: E1rmFormula = 'epley',
): DetectedRecord[] => {
  if (!countsForRecords(set)) {
    return [];
  }
  const records: DetectedRecord[] = [];
  const e1rm = estimateOneRepMax(set.weightKg, set.reps, formula);
  if (e1rm !== null && (bests.e1rm === null || e1rm > bests.e1rm)) {
    records.push({ kind: 'e1rm', value: e1rm, previousValue: bests.e1rm });
  }
  if (bests.heaviestKg === null || toGrams(set.weightKg) > toGrams(bests.heaviestKg)) {
    records.push({ kind: 'heaviest', value: set.weightKg, previousValue: bests.heaviestKg });
  }
  const previousReps = mostRepsAtOrAbove(bests, set.weightKg);
  if (previousReps !== null && set.reps > previousReps) {
    records.push({ kind: 'reps_at_weight', value: set.reps, previousValue: previousReps });
  }
  return records;
};

/**
Walks a workout's sets in order, so a later set must also beat earlier sets in the same workout.
*/
export const detectWorkoutRecords = <T extends RecordSet>(
  initial: ExerciseBests,
  sets: readonly T[],
  formula: E1rmFormula = 'epley',
): { records: { set: T; records: DetectedRecord[] }[]; bests: ExerciseBests } => {
  let bests = initial;
  const records: { set: T; records: DetectedRecord[] }[] = [];
  for (const set of sets) {
    const found = detectRecords(bests, set, formula);
    if (found.length > 0) {
      records.push({ set, records: found });
    }
    bests = addToBests(bests, set, formula);
  }
  return { records, bests };
};

export type PlateStock = { weightKg: number; count: number };
export type PlateLoad = {
  perSide: { weightKg: number; count: number }[];
  totalKg: number;
  /**
  Target minus what the plates reach. Zero when the target is loadable.
  */
  shortKg: number;
};

/**
Greedy loading with the fewest plates. `count` is the number of plates owned, so a side gets half.
*/
export const loadPlates = (targetKg: number, barKg: number, plates: readonly PlateStock[], collarKg = 0): PlateLoad => {
  const fixed = toGrams(barKg) + 2 * toGrams(collarKg);
  let remainingPerSide = Math.max(0, Math.floor((toGrams(targetKg) - fixed) / 2));
  const perSide: { weightKg: number; count: number }[] = [];
  for (const plate of [...plates].sort((a, b) => b.weightKg - a.weightKg)) {
    const grams = toGrams(plate.weightKg);
    const available = Math.floor(plate.count / 2);
    if (grams <= 0 || available <= 0) {
      continue;
    }
    const used = Math.min(available, Math.floor(remainingPerSide / grams));
    if (used > 0) {
      perSide.push({ weightKg: plate.weightKg, count: used });
      remainingPerSide -= used * grams;
    }
  }
  const loadedPerSide = perSide.reduce((sum, plate) => sum + toGrams(plate.weightKg) * plate.count, 0);
  const total = fixed + 2 * loadedPerSide;
  return {
    perSide,
    totalKg: fromGrams(total),
    shortKg: fromGrams(Math.max(0, toGrams(targetKg) - total)),
  };
};

export type WarmupStep = { percent: number; reps: number };
export const DEFAULT_WARMUP_SCHEME: readonly WarmupStep[] = [
  { percent: 0, reps: 10 },
  { percent: 40, reps: 5 },
  { percent: 60, reps: 3 },
  { percent: 75, reps: 2 },
  { percent: 85, reps: 1 },
];

/**
 * Warm-up sets toward a working weight. A step at 0% is the empty bar. Weights round down to what
 * the smallest plate pair can load, and steps that land on the bar or at the working weight are dropped.
 * Works in any one unit. For a lift without a bar, pass 0 as the bar and half the weight step as the plate.
 */
export const generateWarmups = (
  workingKg: number,
  barKg: number,
  smallestPlateKg: number,
  scheme: readonly WarmupStep[] = DEFAULT_WARMUP_SCHEME,
): { weightKg: number; reps: number }[] => {
  const step = 2 * toGrams(smallestPlateKg);
  const bar = toGrams(barKg);
  const working = toGrams(workingKg);
  if (working <= bar || step <= 0) {
    return [];
  }
  const sets: { weightKg: number; reps: number }[] = [];
  let previous = -1;
  for (const { percent, reps } of scheme) {
    let grams = percent === 0 ? bar : bar + Math.floor((Math.round((working * percent) / 100) - bar) / step) * step;
    if (percent !== 0 && grams <= bar) {
      continue;
    }
    grams = Math.max(grams, bar);
    // With no bar (dumbbells, a machine) a step at 0% would be an empty set.
    if (grams <= 0 || grams >= working || grams <= previous) {
      continue;
    }
    sets.push({ weightKg: fromGrams(grams), reps });
    previous = grams;
  }
  return sets;
};

/**
Reps the lifter had left in a set: RIR as logged, or 10 minus the RPE. Null when neither is logged, or when it
is more than 4, which is too far from failure for an estimate to mean anything.
*/
export const repsInReserve = (effort: { rpe: number | null; rir: number | null }): number | null => {
  const reserve = effort.rir ?? (effort.rpe === null ? null : 10 - effort.rpe);
  return reserve === null || reserve < 0 || reserve > 4 ? null : reserve;
};

/**
 * The one-rep max a set suggests once the reps the lifter had left are counted, as an RPE chart reads it:
 * 100 kg × 5 at RPE 8 is taken as 7 reps to failure. Null without an effort, or past {@link MAX_E1RM_REPS}.
 * Records never use it: an RPE is the lifter's own guess, and records only count reps that were done.
 */
export const estimateWithEffort = (
  weightKg: number,
  reps: number,
  effort: { rpe: number | null; rir: number | null },
  formula: E1rmFormula = 'epley',
): number | null => {
  const reserve = repsInReserve(effort);
  if (reserve === null || !(weightKg > 0) || !Number.isSafeInteger(reps) || reps < 1) {
    return null;
  }
  const toFailure = reps + reserve;
  if (toFailure > MAX_E1RM_REPS) {
    return null;
  }
  if (toFailure === 1) {
    return weightKg;
  }
  return round(formula === 'brzycki' ? (weightKg * 36) / (37 - toFailure) : weightKg * (1 + toFailure / 30));
};

export type SetStats = {
  /**
  The set's estimated one-rep max from the reps done.
  */
  e1rm: number | null;
  /**
  The estimate with the reps in reserve counted, when an RPE or RIR is logged.
  */
  effortE1rm: number | null;
  /**
  The best estimate before this workout.
  */
  bestE1rm: number | null;
  /**
  `e1rm` as a whole percentage of `bestE1rm`.
  */
  percentOfBest: number | null;
  /**
  The most reps done before this workout at this weight or heavier. Null when nothing that heavy was lifted.
  */
  bestReps: number | null;
};

/**
How one set compares with the lifter's history, for the numbers shown while logging it.
*/
export const setStats = (
  history: ExerciseBests,
  set: { weightKg: number | null; reps: number | null; rpe: number | null; rir: number | null },
  formula: E1rmFormula = 'epley',
): SetStats | null => {
  if (set.weightKg === null || !(set.weightKg > 0) || set.reps === null || set.reps < 1) {
    return null;
  }
  const e1rm = estimateOneRepMax(set.weightKg, set.reps, formula);
  return {
    e1rm,
    effortE1rm: estimateWithEffort(set.weightKg, set.reps, set, formula),
    bestE1rm: history.e1rm,
    percentOfBest: e1rm === null || history.e1rm === null ? null : Math.round((e1rm / history.e1rm) * 100),
    bestReps: mostRepsAtOrAbove(history, set.weightKg),
  };
};

export type SummarySet = RecordSet & { exerciseId: string };
export type WorkoutSummary = {
  /**
  Every set checked off: warm-ups, failed sets and sets timed rather than counted included.
  */
  setCount: number;
  /**
  Sets past the warm-up with reps done, failed ones included: their reps were still lifted.
  */
  workingSets: number;
  /**
  Reps and the weight moved over every set checked off, warm-ups and failed sets included.
  */
  reps: number;
  volumeKg: number;
  /**
  Heaviest completed working set per exercise that did not fail, in workout order.
  */
  topSets: { exerciseId: string; weightKg: number; reps: number }[];
};

export const summarizeWorkout = (sets: readonly SummarySet[]): WorkoutSummary => {
  let setCount = 0;
  let workingSets = 0;
  let reps = 0;
  let volumeGrams = 0;
  const top = new Map<string, { exerciseId: string; weightKg: number; reps: number }>();
  for (const set of sets) {
    if (!set.completed) {
      continue;
    }
    setCount += 1;
    if (set.reps === null || set.reps <= 0) {
      continue;
    }
    reps += set.reps;
    const weight = set.weightKg ?? 0;
    volumeGrams += toGrams(weight) * set.reps;
    if (set.kind === 'warmup') {
      continue;
    }
    workingSets += 1;
    if (set.failed) {
      continue;
    }
    const current = top.get(set.exerciseId);
    if (
      !current ||
      toGrams(weight) > toGrams(current.weightKg) ||
      (toGrams(weight) === toGrams(current.weightKg) && set.reps > current.reps)
    ) {
      top.set(set.exerciseId, { exerciseId: set.exerciseId, weightKg: weight, reps: set.reps });
    }
  }
  // TypeScript's configured lib does not expose Iterator#toArray yet.
  // eslint-disable-next-line unicorn/prefer-iterator-to-array
  return { setCount, workingSets, reps, volumeKg: fromGrams(volumeGrams), topSets: [...top.values()] };
};
