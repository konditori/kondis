import {
  countsForRecords,
  estimateOneRepMax,
  MAX_E1RM_REPS,
  type E1rmFormula,
  type RecordSet,
} from 'src/strength/calc';

export type ProgressSet = RecordSet & { workoutId: string; activityId: string | null; startedAt: string };

/**
A set someone lifted, and the workout it was in.
*/
export type LiftAt = {
  weightKg: number;
  reps: number;
  workoutId: string;
  activityId: string | null;
  achievedAt: string;
};

export type ExerciseProgress = {
  /**
  Heaviest weight lifted, with the most reps done at it. A tie goes to the earlier set.
  */
  heaviest: LiftAt | null;
  bestE1rm: (LiftAt & { e1rm: number }) | null;
  /**
  Heaviest weight done for each rep count, fewest reps first. Only rep counts someone has done appear.
  */
  repMaxes: LiftAt[];
};

const grams = (kg: number) => Math.round(kg * 1000);

/**
Progress maths over a lift's history: heaviest set, best estimated max and rep maxes.
*/
export class StrengthProgressRepository {
  /**
  Bests for one exercise from its sets, which must be in the order they were lifted.
  */
  exerciseProgress(sets: readonly ProgressSet[], formula: E1rmFormula = 'epley'): ExerciseProgress {
    let heaviest: LiftAt | null = null;
    let bestE1rm: ExerciseProgress['bestE1rm'] = null;
    const repMaxes = new Map<number, LiftAt>();
    for (const set of sets) {
      if (!countsForRecords(set)) {
        continue;
      }
      const lift: LiftAt = {
        weightKg: set.weightKg,
        reps: set.reps,
        workoutId: set.workoutId,
        activityId: set.activityId,
        achievedAt: set.startedAt,
      };
      if (
        !heaviest ||
        grams(set.weightKg) > grams(heaviest.weightKg) ||
        (grams(set.weightKg) === grams(heaviest.weightKg) && set.reps > heaviest.reps)
      ) {
        heaviest = lift;
      }
      const e1rm = estimateOneRepMax(set.weightKg, set.reps, formula);
      if (e1rm !== null && (!bestE1rm || e1rm > bestE1rm.e1rm)) {
        bestE1rm = { ...lift, e1rm };
      }
      if (set.reps <= MAX_E1RM_REPS) {
        const current = repMaxes.get(set.reps);
        if (!current || grams(set.weightKg) > grams(current.weightKg)) {
          repMaxes.set(set.reps, lift);
        }
      }
    }
    return {
      heaviest,
      bestE1rm,
      // TypeScript's configured lib does not expose Iterator#toArray yet.
      // eslint-disable-next-line unicorn/prefer-iterator-to-array
      repMaxes: [...repMaxes.values()].toSorted((left, right) => left.reps - right.reps),
    };
  }
}
