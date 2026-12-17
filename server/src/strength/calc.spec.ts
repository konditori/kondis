import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  addToBests,
  detectWorkoutRecords,
  emptyBests,
  estimateOneRepMax,
  estimateWithEffort,
  generateWarmups,
  loadPlates,
  setStats,
  summarizeWorkout,
  type DetectedRecord,
  type E1rmFormula,
  type ExerciseBests,
  type PlateLoad,
  type PlateStock,
  type RecordSet,
  type SetStats,
  type SummarySet,
  type WorkoutSummary,
} from 'src/strength/calc';

type Fixtures = {
  e1rm: { weightKg: number; reps: number; formula: E1rmFormula; expected: number | null }[];
  plates: {
    name: string;
    targetKg: number;
    barKg: number;
    collarKg: number;
    plates: PlateStock[];
    expected: PlateLoad;
  }[];
  warmups: {
    workingKg: number;
    barKg: number;
    smallestPlateKg: number;
    expected: { weightKg: number; reps: number }[];
  }[];
  records: {
    name: string;
    history: RecordSet[];
    workout: RecordSet[];
    expected: { setIndex: number; records: DetectedRecord[] }[];
  }[];
  effort: {
    weightKg: number;
    reps: number;
    rpe: number | null;
    rir: number | null;
    formula: E1rmFormula;
    expected: number | null;
  }[];
  setStats: {
    name: string;
    history: ExerciseBests;
    set: { weightKg: number | null; reps: number | null; rpe: number | null; rir: number | null };
    formula: E1rmFormula;
    expected: SetStats | null;
  }[];
  summary: { sets: SummarySet[]; expected: WorkoutSummary };
};

// The Kotlin port reads the same file, so the two implementations cannot drift apart.
const fixtures = JSON.parse(readFileSync(new URL('fixtures.json', import.meta.url), 'utf8')) as Fixtures;

describe('estimateOneRepMax', () => {
  it.each(fixtures.e1rm)('$weightKg kg × $reps ($formula) is $expected', ({ weightKg, reps, formula, expected }) => {
    expect(estimateOneRepMax(weightKg, reps, formula)).toBe(expected);
  });
});

describe('estimateWithEffort', () => {
  it.each(fixtures.effort)(
    '$weightKg kg × $reps at RPE $rpe or RIR $rir ($formula) is $expected',
    ({ weightKg, reps, rpe, rir, formula, expected }) => {
      expect(estimateWithEffort(weightKg, reps, { rpe, rir }, formula)).toBe(expected);
    },
  );
});

describe('setStats', () => {
  it.each(fixtures.setStats)('$name', ({ history, set, formula, expected }) => {
    expect(setStats(history, set, formula)).toEqual(expected);
  });
});

describe('loadPlates', () => {
  it.each(fixtures.plates)('$name', ({ targetKg, barKg, collarKg, plates, expected }) => {
    expect(loadPlates(targetKg, barKg, plates, collarKg)).toEqual(expected);
  });

  it('uses only the plates there are pairs of', () => {
    expect(
      loadPlates(70, 20, [
        { weightKg: 25, count: 1 },
        { weightKg: 10, count: 6 },
      ]),
    ).toEqual({
      perSide: [{ weightKg: 10, count: 2 }],
      totalKg: 60,
      shortKg: 10,
    });
  });
});

describe('generateWarmups', () => {
  it.each(fixtures.warmups)('toward $workingKg kg', ({ workingKg, barKg, smallestPlateKg, expected }) => {
    expect(generateWarmups(workingKg, barKg, smallestPlateKg)).toEqual(expected);
  });
});

describe('detectWorkoutRecords', () => {
  it.each(fixtures.records)('$name', ({ history, workout, expected }) => {
    let bests = emptyBests();
    for (const set of history) {
      bests = addToBests(bests, set);
    }
    const { records } = detectWorkoutRecords(bests, workout);
    expect(records.map(({ set, records: found }) => ({ setIndex: workout.indexOf(set), records: found }))).toEqual(
      expected,
    );
  });
});

describe('summarizeWorkout', () => {
  it('counts completed working sets and keeps the top set per exercise', () => {
    expect(summarizeWorkout(fixtures.summary.sets)).toEqual(fixtures.summary.expected);
  });
});
