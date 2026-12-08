import { describe, expect, it } from 'vitest';

import { StrengthProgressRepository, type ProgressSet } from 'src/repositories/strength-progress.repository';

const exerciseProgress = (sets: ProgressSet[]) => new StrengthProgressRepository().exerciseProgress(sets);

const set = (weightKg: number, reps: number, day: number, overrides: Partial<ProgressSet> = {}): ProgressSet => ({
  weightKg,
  reps,
  kind: 'working',
  failed: false,
  completed: true,
  workoutId: `w${day}`,
  activityId: `a${day}`,
  startedAt: `2026-01-${String(day).padStart(2, '0')}T10:00:00.000Z`,
  ...overrides,
});

describe(StrengthProgressRepository.name, () => {
  it('is empty without sets that count', () => {
    expect(exerciseProgress([set(100, 5, 1, { kind: 'warmup' }), set(100, 5, 2, { failed: true })])).toEqual({
      heaviest: null,
      bestE1rm: null,
      repMaxes: [],
    });
  });

  it('keeps the heaviest set apart from the best estimated max', () => {
    const progress = exerciseProgress([set(107.5, 5, 1), set(110, 1, 2), set(100, 3, 3)]);
    expect(progress.heaviest).toMatchObject({ weightKg: 110, reps: 1, workoutId: 'w2' });
    expect(progress.bestE1rm).toMatchObject({ weightKg: 107.5, reps: 5, e1rm: 125.42, workoutId: 'w1' });
  });

  it('takes the most reps at the heaviest weight, and the earlier set on a tie', () => {
    const progress = exerciseProgress([set(110, 1, 1), set(110, 3, 2), set(110, 3, 3)]);
    expect(progress.heaviest).toMatchObject({ reps: 3, workoutId: 'w2', activityId: 'a2' });
  });

  it('lists the heaviest weight for each rep count done', () => {
    const progress = exerciseProgress([
      set(100, 5, 1),
      set(105, 5, 2),
      set(110, 3, 3),
      set(60, 15, 4),
      set(102.5, 5, 5),
    ]);
    expect(progress.repMaxes.map(({ reps, weightKg, workoutId }) => ({ reps, weightKg, workoutId }))).toEqual([
      { reps: 3, weightKg: 110, workoutId: 'w3' },
      { reps: 5, weightKg: 105, workoutId: 'w2' },
    ]);
  });
});
