import { BadRequestError } from 'src/errors';
import type { ExerciseEquipment } from 'src/strength/types';

export const MAX_STRENGTHLOG_CSV_LENGTH = 1_000_000;

export const strengthLogExerciseKeys: Record<string, string> = {
  squat: 'barbell_back_squat',
  'barbell squat': 'barbell_back_squat',
  'dumbbell chest press': 'dumbbell_bench_press',
  'incline dumbbell chest press': 'dumbbell_incline_press',
  'standing barbell shoulder press': 'barbell_overhead_press',
  'overhead press': 'barbell_overhead_press',
  'barbell row': 'barbell_row',
  'chin up': 'bodyweight_chin_up',
  'pull up': 'bodyweight_pull_up',
};

export const exerciseNameKey = (name: string) =>
  name
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

type ImportedSet = {
  exercise: string;
  specialSet: string;
  weightKg: number | null;
  reps: number | null;
  kind: 'warmup' | 'working';
  failed: boolean;
  checked: Date;
  note: string | null;
};

/**
StrengthLog exports only an exercise's name, so a lift Kondis does not know gets its equipment from the words
in it. An axle and the EZ, trap and hex bars load plates like a barbell.
*/
const equipmentPatterns: [RegExp, ExerciseEquipment][] = [
  [/\b(barbell|axle|ez[- ]?bar|trap[- ]?bar|hex[- ]?bar)\b/i, 'barbell'],
  [/\bdumbbells?\b/i, 'dumbbell'],
  [/\bkettlebells?\b/i, 'kettlebell'],
  [/\bcable\b/i, 'cable'],
  [/\b(machine|smith)\b/i, 'machine'],
];

export const equipmentFromName = (name: string): ExerciseEquipment =>
  equipmentPatterns.find(([pattern]) => pattern.test(name))?.[1] ?? 'other';

export type ImportedWorkout = {
  name: string;
  startedAt: Date;
  endedAt: Date;
  notes: string | null;
  feeling: number | null;
  sets: ImportedSet[];
};

function parseRows(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let closingQuote = false;
  for (let index = 0; index < csv.length; index++) {
    const character = csv[index];
    if (quoted) {
      if (character === '"' && csv[index + 1] === '"') {
        field += '"';
        index++;
      } else if (character === '"') {
        quoted = false;
        closingQuote = true;
      } else {
        field += character;
      }
    } else if ([',', '\n', '\r'].includes(character)) {
      row.push(field);
      field = '';
      closingQuote = false;
      if (character !== ',') {
        if (row.some(Boolean)) {
          rows.push(row);
        }
        row = [];
        if (character === '\r' && csv[index + 1] === '\n') {
          index++;
        }
      }
    } else if (character === '"' && field.length === 0 && !closingQuote) {
      quoted = true;
    } else if (character === '"' || closingQuote) {
      throw new BadRequestError({ message: 'The StrengthLog CSV contains an invalid quoted value' });
    } else {
      field += character;
    }
  }
  if (quoted) {
    throw new BadRequestError({ message: 'The StrengthLog CSV contains an unterminated quoted value' });
  }
  row.push(field);
  if (row.some(Boolean)) {
    rows.push(row);
  }
  return rows;
}

export function parseStrengthLogCsv(csv: string): ImportedWorkout[] {
  if (csv.length > MAX_STRENGTHLOG_CSV_LENGTH) {
    throw new BadRequestError({ message: 'The StrengthLog CSV is too large' });
  }
  const [header, ...rows] = parseRows(csv.replace(/^\u{FEFF}/u, ''));
  const required = ['workout', 'start', 'end', 'exercise', 'weight', 'reps', 'warmup', 'fail', 'checked'];
  const columns = new Map(header?.map((field, index) => [field.trim().toLowerCase(), index]));
  if (required.some((name) => !columns.has(name))) {
    throw new BadRequestError({ message: 'This file does not have the expected StrengthLog columns' });
  }
  const workouts = new Map<number, ImportedWorkout>();
  for (const [index, row] of rows.entries()) {
    const read = (column: string) => row[columns.get(column) ?? -1]?.trim() ?? '';
    const invalid = () => new BadRequestError({ message: `Invalid value in StrengthLog row ${index + 2}` });
    const number = (column: string) => (read(column) === '' ? null : Number(read(column)));
    const date = (column: string) => {
      const time = number(column);
      if (time === null || !Number.isSafeInteger(time) || time <= 0 || time > 253_402_300_799_999) {
        throw invalid();
      }
      return new Date(time);
    };
    const checkedRaw = read('checked');
    if (!checkedRaw || checkedRaw === '0') {
      continue;
    }
    const startedAt = date('start');
    const endedAt = date('end');
    const checked = date('checked');
    const name = read('workout');
    const exercise = read('exercise');
    const weightKg = number('weight');
    const reps = number('reps');
    const form = number('form');
    if (
      !name ||
      !exercise ||
      endedAt < startedAt ||
      (weightKg !== null && (!Number.isFinite(weightKg) || weightKg < 0 || weightKg > 2000)) ||
      (reps !== null && (!Number.isSafeInteger(reps) || reps < 0 || reps > 1000))
    ) {
      throw invalid();
    }
    const workout = workouts.get(startedAt.getTime()) ?? {
      name: name.slice(0, 100),
      startedAt,
      endedAt,
      notes: read('workoutcomment').slice(0, 4000) || null,
      feeling: form !== null && form >= 1 && form <= 10 ? Math.ceil(form / 2) : null,
      sets: [],
    };
    workouts.set(startedAt.getTime(), workout);
    workout.sets.push({
      exercise: exercise.slice(0, 100),
      specialSet: read('specialset'),
      weightKg,
      reps,
      kind: read('warmup').toLowerCase() === 'true' ? 'warmup' : 'working',
      failed: read('fail').toLowerCase() === 'true',
      checked,
      note: read('setcomment').slice(0, 1000) || null,
    });
  }
  if (workouts.size === 0) {
    throw new BadRequestError({ message: 'The StrengthLog CSV contains no completed sets' });
  }
  // eslint-disable-next-line unicorn/prefer-iterator-to-array
  return [...workouts.values()].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
}
