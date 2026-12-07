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
export {
  addToBests,
  detectRecords,
  emptyBests,
  generateWarmups,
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
export function plateShape(weightKg: number): {
  height: number;
  width: number;
} {
  if (weightKg >= 10) return { height: 1, width: weightKg >= 20 ? 14 : 11 };
  if (weightKg >= 5) return { height: 0.62, width: 9 };
  if (weightKg >= 2.5) return { height: 0.5, width: 7 };
  if (weightKg >= 1.25) return { height: 0.4, width: 6 };
  return { height: 0.33, width: 5 };
}

export function formatKg(kg: number | null | undefined): string {
  if (kg == null) return "–";
  return Number.isInteger(kg) ? String(kg) : String(Math.round(kg * 100) / 100);
}

export function formatStrengthWeight(
  kg: number,
  unitSystem: UnitSystem,
): string {
  return unitSystem === "imperial"
    ? `${formatKg(kg / 0.45359237)} lb`
    : `${formatKg(kg)} kg`;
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
