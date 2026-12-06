import { describe, expect, it } from 'vitest';

import { emptyBests } from 'src/strength/calc';
import { activeSeconds, buildLiveProgress, findWorkoutRecords, orderSets, type SetLike } from 'src/strength/workout';

const blocks = [
  { id: 'b2', exercise_id: 'bench', position: 2 },
  { id: 'b1', exercise_id: 'squat', position: 1 },
];
const set = (id: string, blockId: string, position: number, overrides: Partial<SetLike> = {}): SetLike => ({
  id,
  block_id: blockId,
  position,
  kind: 'working',
  weight_kg: 100,
  reps: 5,
  failed: false,
  completed_at: null,
  ...overrides,
});
const names = new Map([
  ['squat', 'Back squat'],
  ['bench', 'Bench press'],
]);

describe('orderSets', () => {
  it('orders by block, then by set, and drops sets whose block is gone', () => {
    const ordered = orderSets(blocks, [
      set('s3', 'b2', 1),
      set('s2', 'b1', 2),
      set('s1', 'b1', 1),
      set('x', 'gone', 1),
    ]);
    expect(ordered.map((entry) => entry.id)).toEqual(['s1', 's2', 's3']);
    expect(ordered.map((entry) => entry.exerciseId)).toEqual(['squat', 'squat', 'bench']);
  });
});

describe('activeSeconds', () => {
  it('takes paused time out, and stops the clock while paused', () => {
    expect(activeSeconds('2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', 600, null)).toBe(3000);
    expect(activeSeconds('2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', 0, '2026-01-01T10:30:00Z')).toBe(1800);
  });
});

describe('buildLiveProgress', () => {
  it('shows working sets as marks, records in gold, and the last set lifted', () => {
    const ordered = orderSets(blocks, [
      set('w', 'b1', 0, { kind: 'warmup', weight_kg: 60, completed_at: '2026-01-01T10:01:00Z' }),
      set('s1', 'b1', 1, { completed_at: '2026-01-01T10:05:00Z' }),
      set('s2', 'b1', 2, { weight_kg: 105, completed_at: '2026-01-01T10:09:00Z' }),
      set('s3', 'b1', 3),
      set('p1', 'b2', 1, { weight_kg: 80 }),
    ]);
    const bests = new Map([
      ['squat', { ...emptyBests(), heaviestKg: 100, e1rm: 116.67, repsByWeight: [{ weightKg: 100, reps: 5 }] }],
    ]);
    const records = findWorkoutRecords(ordered, bests, 'epley');

    const progress = buildLiveProgress({
      workout: { id: 'w1', name: 'Legs', paused_seconds: 0, paused_at: null },
      blocks,
      ordered,
      exerciseNames: names,
      records,
    });

    expect(progress).toMatchObject({
      setsDone: 2,
      setsPlanned: 4,
      volumeKg: 1025,
      lastSet: { exerciseName: 'Back squat', weightKg: 105, reps: 5, kind: 'working' },
      exercises: [
        { exerciseName: 'Back squat', marks: ['done', 'record', 'open'] },
        { exerciseName: 'Bench press', marks: ['open'] },
      ],
      records: [
        { exerciseName: 'Back squat', kind: 'e1rm', value: 122.5 },
        { exerciseName: 'Back squat', kind: 'heaviest', value: 105 },
      ],
    });
  });

  it('joins back-to-back blocks of the same exercise into one line', () => {
    const twice = [
      { id: 'a', exercise_id: 'squat', position: 1 },
      { id: 'b', exercise_id: 'squat', position: 2 },
    ];
    const progress = buildLiveProgress({
      workout: { id: 'w1', name: 'Legs', paused_seconds: 0, paused_at: null },
      blocks: twice,
      ordered: orderSets(twice, [set('1', 'a', 1), set('2', 'b', 1)]),
      exerciseNames: names,
      records: [],
    });
    expect(progress.exercises).toEqual([{ exerciseId: 'squat', exerciseName: 'Back squat', marks: ['open', 'open'] }]);
  });
});
