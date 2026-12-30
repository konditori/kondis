import {
  EMMA_USER_ID,
  JOHN_USER_ID,
  LUCAS_USER_ID,
  MARCUS_USER_ID,
  MAYA_USER_ID,
  OSCAR_USER_ID,
  SOFIA_USER_ID,
  type DemoCommentConfig,
} from 'src/demo/demo-data';
import type { SetKind } from 'src/strength/calc';
import type { KondisExecutor } from 'src/types';

export type DemoWorkoutSet = { kind: SetKind; weightKg: number; reps: number; failed?: boolean };
export type DemoWorkoutExercise = {
  /**
  The stable key of a built-in exercise.
  */
  key: string;
  sets: readonly DemoWorkoutSet[];
};

export type DemoWorkout = {
  activityId: string;
  ownerId: string;
  startedAt: Date;
  durationS: number;
  title: string;
  description: string;
  exercises: readonly DemoWorkoutExercise[];
  comments: readonly DemoCommentConfig[];
  likes: readonly string[];
};

const warmup = (weightKg: number, reps: number): DemoWorkoutSet => ({ kind: 'warmup', weightKg, reps });
const working = (weightKg: number, reps: number): DemoWorkoutSet => ({ kind: 'working', weightKg, reps });
const failed = (weightKg: number, reps: number): DemoWorkoutSet => ({ kind: 'working', weightKg, reps, failed: true });
const repeat = (count: number, set: DemoWorkoutSet): DemoWorkoutSet[] => Array.from({ length: count }, () => set);

// The later workouts of a lifter are heavier, so the demo has records and a curve for each lift.
export const DEMO_WORKOUTS: readonly DemoWorkout[] = [
  {
    activityId: '5f0c2b1e-7a3d-4c69-9d52-1e8b64a7c301',
    ownerId: JOHN_USER_ID,
    startedAt: new Date('2026-08-05T16:30:00.000Z'),
    durationS: 3720,
    title: 'Squat, bench and rows',
    description: 'First barbell session after the holidays. Kept it light.',
    exercises: [
      { key: 'barbell_back_squat', sets: [warmup(20, 10), warmup(60, 5), ...repeat(3, working(90, 5))] },
      { key: 'barbell_bench_press', sets: [warmup(40, 8), ...repeat(3, working(70, 5))] },
      { key: 'barbell_row', sets: repeat(3, working(60, 8)) },
    ],
    comments: [{ userId: MARCUS_USER_ID, body: 'Welcome back to the rack. The stairs will hate you tomorrow.' }],
    likes: [SOFIA_USER_ID, MARCUS_USER_ID],
  },
  {
    activityId: 'c81d4e92-05b6-4f3a-8e17-92d0a6f53b02',
    ownerId: MARCUS_USER_ID,
    startedAt: new Date('2026-08-06T17:10:00.000Z'),
    durationS: 4680,
    title: 'Triples across',
    description: 'Squat, bench and deadlift. Everything moved well.',
    exercises: [
      {
        key: 'barbell_back_squat',
        sets: [warmup(60, 5), warmup(100, 3), warmup(120, 2), ...repeat(3, working(140, 3))],
      },
      { key: 'barbell_bench_press', sets: [warmup(60, 5), warmup(80, 3), ...repeat(3, working(100, 3))] },
      { key: 'barbell_deadlift', sets: [warmup(100, 5), warmup(150, 3), ...repeat(2, working(180, 3))] },
    ],
    comments: [{ userId: JOHN_USER_ID, body: 'Your warm-up is my one-rep max.' }],
    likes: [JOHN_USER_ID, LUCAS_USER_ID],
  },
  {
    activityId: '2e97a4d6-b148-47f5-a0c3-6b3f18e2dc03',
    ownerId: JOHN_USER_ID,
    startedAt: new Date('2026-08-14T16:45:00.000Z'),
    durationS: 3840,
    title: 'Adding a little weight',
    description: '5 kg more on the squat and it still felt fine.',
    exercises: [
      { key: 'barbell_back_squat', sets: [warmup(20, 10), warmup(65, 5), ...repeat(3, working(95, 5))] },
      { key: 'barbell_bench_press', sets: [warmup(40, 8), ...repeat(3, working(72.5, 5))] },
      { key: 'barbell_row', sets: repeat(3, working(62.5, 8)) },
    ],
    comments: [],
    likes: [MARCUS_USER_ID, EMMA_USER_ID],
  },
  {
    activityId: '74b3f05c-e2a9-4d81-b6f4-0c59d7183e04',
    ownerId: MARCUS_USER_ID,
    startedAt: new Date('2026-08-15T09:20:00.000Z'),
    durationS: 4860,
    title: 'Saturday barbell club',
    description: '',
    exercises: [
      {
        key: 'barbell_back_squat',
        sets: [warmup(60, 5), warmup(100, 3), warmup(125, 2), ...repeat(3, working(145, 3))],
      },
      { key: 'barbell_bench_press', sets: [warmup(60, 5), warmup(80, 3), ...repeat(3, working(102.5, 3))] },
      { key: 'barbell_deadlift', sets: [warmup(100, 5), warmup(150, 3), working(190, 3), working(190, 2)] },
    ],
    comments: [{ userId: SOFIA_USER_ID, body: 'The whole gym heard that last deadlift.' }],
    likes: [JOHN_USER_ID, SOFIA_USER_ID],
  },
  {
    activityId: 'a6d8135b-49ce-4072-8fb1-d72e90c46f05',
    ownerId: EMMA_USER_ID,
    startedAt: new Date('2026-08-18T05:15:00.000Z'),
    durationS: 3060,
    title: 'Power cleans before coffee',
    description: 'Nobody else in the gym, so all the good plates were mine.',
    exercises: [
      { key: 'barbell_power_clean', sets: [warmup(20, 5), warmup(35, 3), ...repeat(4, working(47.5, 3))] },
      { key: 'barbell_push_press', sets: [warmup(20, 8), ...repeat(3, working(37.5, 5))] },
      { key: 'barbell_front_squat', sets: [warmup(40, 5), ...repeat(3, working(52.5, 5))] },
    ],
    comments: [{ userId: OSCAR_USER_ID, body: 'Before coffee? That should be a disqualification.' }],
    likes: [JOHN_USER_ID, SOFIA_USER_ID, MAYA_USER_ID],
  },
  {
    activityId: '18e5c7f2-6d04-4b9e-93a8-f5417b0ad206',
    ownerId: JOHN_USER_ID,
    startedAt: new Date('2026-08-21T16:20:00.000Z'),
    durationS: 3300,
    title: 'Deadlift and press',
    description: 'Short and heavy.',
    exercises: [
      { key: 'barbell_deadlift', sets: [warmup(60, 5), warmup(100, 3), working(125, 5), working(130, 5)] },
      { key: 'barbell_overhead_press', sets: [warmup(20, 10), ...repeat(2, working(45, 5)), failed(45, 4)] },
      { key: 'barbell_curl', sets: repeat(3, working(30, 10)) },
    ],
    comments: [{ userId: EMMA_USER_ID, body: 'Curls on a Friday. We all know what those are for.' }],
    likes: [MARCUS_USER_ID, EMMA_USER_ID],
  },
  {
    activityId: 'db4290a7-3f5e-4186-a7dc-8e06b1f97507',
    ownerId: SOFIA_USER_ID,
    startedAt: new Date('2026-08-23T08:40:00.000Z'),
    durationS: 3900,
    title: 'Strong legs for the hills',
    description: 'Hip thrusts now, trail running later.',
    exercises: [
      { key: 'barbell_front_squat', sets: [warmup(20, 8), warmup(40, 5), ...repeat(3, working(55, 6))] },
      { key: 'barbell_romanian_deadlift', sets: [warmup(50, 8), ...repeat(3, working(75, 8))] },
      { key: 'barbell_hip_thrust', sets: [warmup(60, 8), ...repeat(2, working(100, 8)), working(110, 6)] },
    ],
    comments: [{ userId: JOHN_USER_ID, body: 'So that is how you drop me on every climb.' }],
    likes: [JOHN_USER_ID, MARCUS_USER_ID, EMMA_USER_ID],
  },
  {
    activityId: '9c61fe38-a70d-4532-bd4b-27a8e5c30f08',
    ownerId: MARCUS_USER_ID,
    startedAt: new Date('2026-08-25T17:05:00.000Z'),
    durationS: 5040,
    title: 'Two hundred!',
    description: 'Finally pulled 200 kg. Going to be unbearable about it all week.',
    exercises: [
      {
        key: 'barbell_back_squat',
        sets: [warmup(60, 5), warmup(100, 3), warmup(130, 2), ...repeat(3, working(150, 3))],
      },
      { key: 'barbell_bench_press', sets: [warmup(60, 5), warmup(85, 3), working(105, 3), working(105, 2)] },
      { key: 'barbell_deadlift', sets: [warmup(100, 5), warmup(150, 3), warmup(180, 1), working(200, 2)] },
    ],
    comments: [
      { userId: SOFIA_USER_ID, body: 'Huge! Congratulations!' },
      { userId: LUCAS_USER_ID, body: 'That is roughly one adult moose. A small one, but still.' },
    ],
    likes: [JOHN_USER_ID, SOFIA_USER_ID, LUCAS_USER_ID],
  },
  {
    activityId: '47f8d1ac-82e3-4e60-8b95-b3c64f7e2a09',
    ownerId: JOHN_USER_ID,
    startedAt: new Date('2026-08-27T16:30:00.000Z'),
    durationS: 4020,
    title: 'Triple digits on the squat',
    description: '100 kg for five. The bench had other plans.',
    exercises: [
      {
        key: 'barbell_back_squat',
        sets: [warmup(20, 10), warmup(60, 5), warmup(80, 3), ...repeat(3, working(100, 5))],
      },
      { key: 'barbell_bench_press', sets: [warmup(40, 8), ...repeat(2, working(75, 5)), failed(75, 4)] },
      { key: 'barbell_row', sets: repeat(3, working(65, 8)) },
    ],
    comments: [
      { userId: MARCUS_USER_ID, body: 'Depth was good too. I checked.' },
      { userId: SOFIA_USER_ID, body: 'Well done! Big plates on both sides look good on you.' },
    ],
    likes: [SOFIA_USER_ID, MARCUS_USER_ID, EMMA_USER_ID],
  },
];

/**
The workout that is always in progress. Its top sets beat every workout Marcus has finished above, so followers see
records being set.
*/
export const DEMO_LIVE_WORKOUT: Pick<DemoWorkout, 'ownerId' | 'title' | 'exercises'> = {
  ownerId: MARCUS_USER_ID,
  title: 'Heavy day: squat, bench, deadlift',
  exercises: [
    {
      key: 'barbell_back_squat',
      sets: [warmup(60, 5), warmup(100, 3), warmup(130, 2), ...repeat(2, working(150, 3)), working(155, 3)],
    },
    {
      key: 'barbell_bench_press',
      sets: [warmup(60, 5), warmup(85, 3), ...repeat(2, working(102.5, 3)), working(107.5, 2)],
    },
    {
      key: 'barbell_deadlift',
      sets: [warmup(100, 5), warmup(150, 3), warmup(180, 1), working(190, 3), working(200, 2), working(210, 1)],
    },
  ],
};

/**
The ids and names of built-in exercises, by key. The ids differ from one database to the next.
*/
export const findDemoExercises = async (
  executor: KondisExecutor,
  workouts: readonly Pick<DemoWorkout, 'exercises'>[],
): Promise<(key: string) => { id: string; name: string }> => {
  const keys = [...new Set(workouts.flatMap(({ exercises }) => exercises.map(({ key }) => key)))];
  const rows = await executor.selectFrom('exercise').select(['id', 'key', 'name']).where('key', 'in', keys).execute();
  const byKey = new Map(rows.map(({ id, key, name }) => [key, { id, name }]));
  return (key) => {
    const exercise = byKey.get(key);
    if (!exercise) {
      throw new Error(`Missing demo exercise ${key}`);
    }
    return exercise;
  };
};
