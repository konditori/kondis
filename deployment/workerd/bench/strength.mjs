// A synthetic strength training history for the import benchmark: a workout every two or three days, each with
// five exercises of four working sets, warm-ups on the first, and a weight that slowly goes up. The same seed always
// gives the same history. It comes as a StrengthLog CSV or as the strength part of a Kondis takeout.
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../server/package.json', import.meta.url));
const { TextReader, Uint8ArrayWriter, ZipWriter } = require('@zip.js/zip.js');

// Names StrengthLog uses, with the key of the built-in exercise they are, or null for one Kondis does not have.
const EXERCISES = [
  { name: 'Squat', key: 'barbell_back_squat', start: 80 },
  { name: 'Bench Press', key: 'barbell_bench_press', start: 60 },
  { name: 'Deadlift', key: 'barbell_deadlift', start: 100 },
  { name: 'Barbell Row', key: 'barbell_row', start: 50 },
  { name: 'Overhead Press', key: 'barbell_overhead_press', start: 40 },
  { name: 'Pull Up', key: 'bodyweight_pull_up', start: 0 },
  { name: 'Seated Axle Press', key: null, start: 35 },
  { name: 'Cable Fly', key: null, start: 15 },
];
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST = Date.UTC(2023, 0, 2, 17);

function random(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/**
The history as plain data: workouts with their exercises and sets, oldest first.
*/
export function makeHistory({ workouts = 450, seed = 1 } = {}) {
  const next = random(seed);
  const history = [];
  let day = FIRST;
  for (let index = 0; index < workouts; index++) {
    const startedAt = day + Math.floor(next() * 60) * 60_000;
    const picked = EXERCISES.filter((_, position) => (position + index) % EXERCISES.length < 5);
    let clock = startedAt + 5 * 60_000;
    const exercises = picked.map((exercise, position) => {
      const top = exercise.start + Math.floor(index / 6) * 2.5;
      const sets = [];
      if (position === 0) {
        for (const share of [0.5, 0.7]) {
          clock += 90_000;
          sets.push({ kind: 'warmup', weightKg: Math.round(top * share), reps: 5, at: clock });
        }
      }
      for (let set = 0; set < 4; set++) {
        clock += 120_000 + Math.floor(next() * 60_000);
        sets.push({
          kind: 'working',
          weightKg: top,
          reps: 5 + Math.floor(next() * 4),
          failed: next() < 0.03,
          at: clock,
        });
      }
      return { ...exercise, sets };
    });
    history.push({
      id: `bench-workout-${index + 1}`,
      name: index % 2 === 0 ? 'Upper' : 'Lower',
      startedAt,
      endedAt: clock + 5 * 60_000,
      feeling: 1 + Math.floor(next() * 5),
      exercises,
    });
    day += (next() < 0.5 ? 2 : 3) * DAY_MS;
  }
  return history;
}

const csvField = (value) =>
  /[",\n\r]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value);

/**
A StrengthLog export of the history: one row per set, every set checked off.
*/
export function makeStrengthLog(parameters) {
  const history = makeHistory(parameters);
  const rows = ['workout,start,end,exercise,specialset,weight,reps,warmup,fail,checked,setComment,workoutComment,form'];
  for (const workout of history) {
    for (const exercise of workout.exercises) {
      for (const set of exercise.sets) {
        rows.push(
          [
            workout.name,
            workout.startedAt,
            workout.endedAt,
            exercise.name,
            '',
            set.weightKg,
            set.reps,
            set.kind === 'warmup',
            Boolean(set.failed),
            set.at,
            '',
            '',
            workout.feeling * 2,
          ]
            .map(csvField)
            .join(','),
        );
      }
    }
  }
  return { csv: rows.join('\r\n'), summary: summarize(history) };
}

/**
A Kondis takeout that holds only strength training, as the strength part of a real one does.
*/
export async function makeKondisStrengthTakeout(parameters) {
  const history = makeHistory(parameters);
  const iso = (time) => new Date(time).toISOString();
  const exerciseId = (exercise) =>
    `bench-exercise-${EXERCISES.indexOf(EXERCISES.find(({ name }) => name === exercise.name))}`;
  const workouts = history.map((workout) => ({
    id: workout.id,
    name: workout.name,
    status: 'finished',
    started_at: iso(workout.startedAt),
    ended_at: iso(workout.endedAt),
    timezone_offset_minutes: 60,
    paused_s: 0,
    routine_id: null,
    bodyweight_kg: 80,
    feeling: workout.feeling,
    sleep: null,
    stress: null,
    calories_kcal: null,
    notes: null,
    location: null,
    exercises: workout.exercises.map((exercise, position) => ({
      position: position + 1,
      exercise_id: exerciseId(exercise),
      exercise_key: exercise.key,
      exercise_name: exercise.name,
      superset_key: null,
      rest_s: 120,
      note: null,
      sets: exercise.sets.map((set, index) => ({
        position: index + 1,
        kind: set.kind,
        weight_kg: set.weightKg,
        entered_unit: 'kg',
        reps: set.reps,
        duration_s: null,
        distance_m: null,
        rpe: null,
        rir: null,
        failed: Boolean(set.failed),
        max_reps: false,
        note: null,
        completed_at: iso(set.at),
        target_weight_kg: null,
        target_reps: null,
        target_rpe: null,
      })),
    })),
  }));
  const exercises = EXERCISES.map((exercise) => ({
    id: exerciseId(exercise),
    custom: exercise.key === null,
    key: exercise.key,
    name: exercise.name,
    equipment: exercise.name === 'Pull Up' ? 'bodyweight' : exercise.name === 'Cable Fly' ? 'cable' : 'barbell',
    measure: 'weight_reps',
    category: 'full_body',
    unilateral: false,
    archived_at: null,
  }));
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 1 });
  const add = (name, text) => writer.add(`kondis-takeout/${name}`, new TextReader(text));
  await add('manifest.json', JSON.stringify({ format: 'kondis-takeout', part: 1, parts: 1 }));
  await add('strength/workouts.jsonl', workouts.map((workout) => JSON.stringify(workout)).join('\n'));
  await add('strength/exercises.json', JSON.stringify(exercises));
  return { archive: await writer.close(), summary: summarize(history) };
}

function summarize(history) {
  return {
    workouts: history.length,
    sets: history.reduce(
      (sum, workout) => sum + workout.exercises.reduce((count, { sets }) => count + sets.length, 0),
      0,
    ),
  };
}
