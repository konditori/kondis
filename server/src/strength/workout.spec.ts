import { describe, expect, it } from 'vitest';

import { emptyBests } from 'src/strength/calc';
import {
  activeSeconds,
  buildLiveProgress,
  changedLifts,
  defaultWorkoutName,
  findWorkoutRecords,
  isDefaultName,
  orderSets,
  type LiveExercise,
  type SetLike,
} from 'src/strength/workout';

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
const exercises = new Map<string, LiveExercise>([
  ['squat', { name: 'Back squat', equipment: 'barbell', barKg: 20 }],
  ['bench', { name: 'Bench press', equipment: 'barbell', barKg: 15 }],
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

describe('changedLifts', () => {
  const done = '2026-01-01T10:05:00Z';
  const before = {
    blocks: [...blocks, { id: 'b3', exercise_id: 'squat', position: 3 }],
    sets: [
      set('s0', 'b1', 0, { kind: 'warmup', weight_kg: 60, completed_at: done }),
      set('s1', 'b1', 1, { completed_at: done }),
      set('s2', 'b2', 1, { completed_at: done }),
      set('s3', 'b3', 1, { completed_at: done }),
    ],
  };
  const withSet = (id: string, changes: Partial<SetLike>) => ({
    ...before,
    sets: before.sets.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry)),
  });
  const withBlock = (id: string, changes: Partial<(typeof blocks)[number]>) => ({
    ...before,
    blocks: before.blocks.map((block) => (block.id === id ? { ...block, ...changes } : block)),
  });

  it.each<[string, typeof before, string[]]>([
    ['nothing', structuredClone(before), []],
    ['the weight', withSet('s2', { weight_kg: 102.5 }), ['bench']],
    ['the reps', withSet('s2', { reps: 6 }), ['bench']],
    ['the kind', withSet('s2', { kind: 'warmup' }), ['bench']],
    ['a warm-up into a working set', withSet('s0', { kind: 'working' }), ['squat']],
    ['whether it failed', withSet('s2', { failed: true }), ['bench']],
    ['when it was done', withSet('s2', { completed_at: '2026-01-01T10:06:00Z' }), ['bench']],
    ['the weight of a warm-up', withSet('s0', { weight_kg: 70 }), []],
    ['the block of a set', withSet('s2', { block_id: 'b1', position: 2 }), ['squat', 'bench']],
    ['the exercise of a block', withBlock('b2', { exercise_id: 'row' }), ['bench', 'row']],
    ['the order of two sets', withSet('s1', { block_id: 'b3', position: 2 }), ['squat']],
    ['the order of two blocks of one lift', withBlock('b1', { position: 4 }), ['squat']],
    ['the order of two lifts', withBlock('b2', { position: 0 }), []],
    ['a set less', { ...before, sets: before.sets.filter(({ id }) => id !== 's2') }, ['bench']],
    ['a set more', { ...before, sets: [...before.sets, set('s4', 'b2', 2, { completed_at: done })] }, ['bench']],
    ['a block less', { ...before, blocks: blocks.filter(({ id }) => id !== 'b2') }, ['bench', 'squat']],
  ])('finds the lifts whose records can change with %s', (_, after, lifts) => {
    expect(changedLifts(before, after, new Set()).toSorted()).toEqual(lifts.toSorted());
  });

  it('finds the lift of a set that was written, unless it held no record', () => {
    expect(changedLifts(before, before, new Set(['s2', 'new']))).toEqual(['bench']);
    expect(changedLifts(before, before, new Set(['s0']))).toEqual([]);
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
      exercises,
      records,
    });

    expect(progress).toMatchObject({
      setsDone: 2,
      setsPlanned: 4,
      // The warm-up is no mark, but its weight was lifted.
      volumeKg: 1325,
      lastSet: { exerciseName: 'Back squat', weightKg: 105, reps: 5, kind: 'working' },
      exercises: [
        { exerciseName: 'Back squat', marks: ['done', 'record', 'open'] },
        { exerciseName: 'Bench press', marks: ['open'] },
      ],
      // The bench has no set done yet.
      lifts: [
        {
          exerciseId: 'squat',
          exerciseName: 'Back squat',
          equipment: 'barbell',
          barKg: 20,
          sets: [
            { weightKg: 100, reps: 5 },
            { weightKg: 105, reps: 5 },
          ],
        },
      ],
      weightUnit: 'kg',
      records: [
        { exerciseId: 'squat', exerciseName: 'Back squat', kind: 'e1rm', value: 122.5, weightKg: 105, reps: 5 },
        { exerciseName: 'Back squat', kind: 'heaviest', value: 105, previousValue: 100, weightKg: 105, reps: 5 },
      ],
    });
    expect(progress.lifts).toHaveLength(1);
  });

  it('shows a lift by its warm-ups until a set counts, and once however many blocks it has', () => {
    const at = '2026-01-01T10:01:00Z';
    const split = [
      { id: 'a', exercise_id: 'squat', position: 1 },
      { id: 'b', exercise_id: 'bench', position: 2 },
      { id: 'c', exercise_id: 'squat', position: 3 },
    ];
    const progress = buildLiveProgress({
      workout: { id: 'w1', name: 'Legs', paused_seconds: 0, paused_at: null },
      blocks: split,
      ordered: orderSets(split, [
        set('1', 'a', 1, { completed_at: at }),
        set('2', 'b', 1, { kind: 'warmup', weight_kg: 40, entered_unit: 'lb', completed_at: at }),
        set('3', 'b', 2, { kind: 'warmup', weight_kg: 60 }),
        set('4', 'c', 1, { weight_kg: 90, completed_at: at }),
        set('5', 'c', 2, { failed: true, completed_at: at }),
      ]),
      exercises,
      records: [],
    });
    expect(progress.lifts!.map(({ exerciseId, sets }) => [exerciseId, sets.map(({ weightKg }) => weightKg)])).toEqual([
      ['squat', [100, 90]],
      ['bench', [40]],
    ]);
    // Entered in both units, so there is no one unit to read it in.
    expect(progress).not.toHaveProperty('weightUnit');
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
      exercises,
      records: [],
    });
    expect(progress.exercises).toEqual([{ exerciseId: 'squat', exerciseName: 'Back squat', marks: ['open', 'open'] }]);
  });
});

describe('defaultWorkoutName', () => {
  // 20:39 UTC on Wednesday 16 December 2026 is 21:39 in Stockholm.
  const startedAt = '2026-12-16T20:39:00.000Z';

  it("names the weekday and part of day in the lifter's time zone", () => {
    expect(defaultWorkoutName(startedAt, 60)).toBe('Wednesday Evening');
    expect(defaultWorkoutName(startedAt, 180)).toBe('Wednesday Night');
    expect(defaultWorkoutName('2026-12-16T23:30:00.000Z', 60)).toBe('Thursday Night');
  });

  it('lists the first three lifts and leaves the rest to "etc."', () => {
    expect(defaultWorkoutName(startedAt, 60, ['Squat', 'Seated Barbell Overhead Press', 'Deadlift'])).toBe(
      'Wednesday Evening: Squat, Seated Barbell Overhead Press, Deadlift',
    );
    expect(defaultWorkoutName(startedAt, 60, ['Squat', 'Bench press', 'Deadlift', 'Chin-up'])).toBe(
      'Wednesday Evening: Squat, Bench press, Deadlift etc.',
    );
  });

  it('drops lifts until the name fits the 100 characters a name may have', () => {
    const long = 'Seated Barbell Overhead Press';
    const name = defaultWorkoutName(startedAt, 60, [long, long, long]);
    expect(name).toBe(`Wednesday Evening: ${long}, ${long} etc.`);
    expect(name.length).toBeLessThanOrEqual(100);
    expect(defaultWorkoutName(startedAt, 60, ['x'.repeat(100)])).toBe('Wednesday Evening');
  });

  it('recognises the names it gave, the older form included', () => {
    const workout = { started_at: startedAt, timezone_offset_minutes: 60 };
    expect(isDefaultName('Wednesday Evening: Squat', workout, ['Squat'])).toBe(true);
    expect(isDefaultName('Evening workout', workout, ['Squat'])).toBe(true);
    expect(isDefaultName('Wednesday Evening', workout, ['Squat'])).toBe(false);
    expect(isDefaultName('Leg day', workout, [])).toBe(false);
  });
});
