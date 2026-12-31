import type { ExerciseListDtoOutput } from '@kondis/sdk';
import type { Page } from '@playwright/test';
import { headers, json } from './fixtures';

export async function squatId(page: Page) {
  const exercises = (await json(page.request.get('/api/v1/strength/exercises?q=Squat'))) as ExerciseListDtoOutput;
  return exercises.find(({ name }) => name === 'Squat')!.id;
}

/**
Logs a finished workout with sets of five squats.
*/
export async function logSquats(
  page: Page,
  { name, startedAt, weightKg, sets }: { name: string; startedAt: number; weightKg: number; sets: number },
) {
  const workouts = '/api/v1/strength/workouts';
  const [id, blockId] = [crypto.randomUUID(), crypto.randomUUID()];
  const exerciseId = await squatId(page);
  const start = new Date(startedAt).toISOString();
  const done = new Date(startedAt + 5 * 60_000).toISOString();
  const op = (at: string) => ({ opId: crypto.randomUUID(), at });
  const ops = [
    { ...op(start), type: 'block.upsert', id: blockId, exerciseId, position: 1 },
    ...Array.from({ length: sets }, (_, index) => ({
      ...op(done),
      type: 'set.upsert',
      id: crypto.randomUUID(),
      blockId,
      position: index + 1,
      kind: 'working',
      weightKg,
      reps: 5,
      completedAt: done,
    })),
  ];
  const data = { id, name, startedAt: start, timezoneOffsetMinutes: 0 };
  await json(page.request.post(workouts, { headers, data }));
  await json(page.request.post(`${workouts}/${id}/ops`, { headers, data: { ops } }));
  await json(page.request.post(`${workouts}/${id}/finish`, { headers, data: { endedAt: done } }));
}
