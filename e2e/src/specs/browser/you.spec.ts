/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import type { ExerciseListDtoOutput } from '@kondis/sdk';
import type { APIResponse } from '@playwright/test';
import { expect, test } from '../../browser/fixtures';

const origin = 'http://127.0.0.1:2396';
const headers = { origin };

const json = async (request: Promise<APIResponse>): Promise<unknown> => {
  const response = await request;
  expect(response.ok(), `${response.status()} ${response.url()}`).toBe(true);
  return response.json();
};

const metrics = (distance: number, movingTime: number) => ({
  elapsedTime: movingTime + 30,
  movingTime,
  distance,
  elevationGain: null,
  elevationLoss: null,
  avgSpeed: distance / movingTime,
  maxSpeed: null,
  avgHr: null,
  maxHr: null,
  avgCadence: null,
  maxCadence: null,
  avgPower: null,
  maxPower: null,
  normalizedPower: null,
  calories: null,
});

test('lists runs and lifts on You, and the same log on a followed profile', async ({ browser, page }, info) => {
  const api = page.request;
  const owner = (await json(api.get('/api/v1/auth/me'))) as { id: string };
  const suffix = crypto.randomUUID().slice(0, 8);
  const runName = `You page run ${suffix}`;
  const liftName = `You page lifts ${suffix}`;
  const runAt = new Date(Date.now() - 60 * 60_000);
  const liftAt = new Date(Date.now() - 3 * 60 * 60_000);

  await json(
    api.post('/api/v1/activities', {
      headers,
      data: {
        sport: 'run',
        name: runName,
        description: null,
        tags: [],
        startedAt: runAt.toISOString(),
        timezoneOffsetMinutes: 0,
        metrics: metrics(6000, 1800),
        streams: [],
        laps: [],
      },
    }),
  );

  const exercises = (await json(api.get('/api/v1/strength/exercises?q=Squat'))) as ExerciseListDtoOutput;
  const squat = exercises.find(({ name }) => name === 'Squat')!;
  const workout = crypto.randomUUID();
  const block = crypto.randomUUID();
  const checkedAt = new Date(liftAt.getTime() + 5 * 60_000).toISOString();
  await json(
    api.post('/api/v1/strength/workouts', {
      headers,
      data: { id: workout, name: liftName, startedAt: liftAt.toISOString(), timezoneOffsetMinutes: 0 },
    }),
  );
  await json(
    api.post(`/api/v1/strength/workouts/${workout}/ops`, {
      headers,
      data: {
        ops: [
          {
            type: 'block.upsert',
            opId: crypto.randomUUID(),
            at: liftAt.toISOString(),
            id: block,
            exerciseId: squat.id,
            position: 1,
          },
          ...[1, 2].map((position) => ({
            type: 'set.upsert',
            opId: crypto.randomUUID(),
            at: checkedAt,
            id: crypto.randomUUID(),
            blockId: block,
            position,
            kind: 'working',
            weightKg: 100,
            reps: 5,
            completedAt: checkedAt,
          })),
        ],
      },
    }),
  );
  await json(api.post(`/api/v1/strength/workouts/${workout}/finish`, { headers, data: { endedAt: checkedAt } }));

  await page.goto('/');
  const navigation = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(navigation.getByRole('button', { name: 'Record', exact: true })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Best efforts' })).toBeVisible();
  await navigation.getByRole('link', { name: 'You' }).click();
  await expect(page).toHaveURL(`${origin}/you`);

  const month = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(runAt);
  await expect(page.getByRole('heading', { name: month })).toBeVisible();
  const rows = page.getByTestId('log-row');
  const run = rows.filter({ hasText: runName });
  const lifts = rows.filter({ hasText: liftName });
  await expect(run).toContainText('6.00 km');
  await expect(run).toContainText('30:00');
  await expect(lifts).toContainText('Squat 100 kg × 5');
  await expect(lifts).toContainText('2 sets');
  await expect(lifts).toContainText('1,000 kg');
  // Newest first: the run came after the lifts.
  const names = await rows.allTextContents();
  const runIndex = names.findIndex((text) => text.includes(runName));
  const liftIndex = names.findIndex((text) => text.includes(liftName));
  expect(runIndex).toBeLessThan(liftIndex);
  await expect(page.getByTestId('month-totals').first()).toContainText('workout');
  await expect(page.getByRole('heading', { name: 'Records' })).toBeVisible();
  await expect(page.getByTestId('profile-record').filter({ hasText: 'Squat' })).toContainText('e1RM');
  await page.screenshot({ path: info.outputPath('you.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('you-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });

  await run.click();
  await expect(page).toHaveURL(/\/activities\//);
  await expect(page.getByRole('heading', { name: runName })).toBeVisible();

  await page.goto(`/people/${owner.id}`);
  await expect(page).toHaveURL(`${origin}/you`);

  await page.getByRole('button', { name: 'Record', exact: true }).click();
  const record = page.getByRole('dialog', { name: 'Record' });
  await expect(record.getByRole('button', { name: 'Start a workout' })).toBeVisible();
  await expect(record.getByRole('heading', { name: 'Past workouts' })).toHaveCount(0);
  await record.getByRole('button', { name: 'Close' }).click();

  const credentials = { email: `you-${crypto.randomUUID()}@example.com`, password: 'you-page-test-password' };
  const registered = await api.post('/api/v1/auth/register', {
    headers,
    data: { ...credentials, firstName: 'Profile', lastName: 'Viewer' },
  });
  expect(registered.status()).toBe(201);
  const viewer = await browser.newPage({ baseURL: origin });
  try {
    await viewer.goto('/login');
    await viewer.locator('input[name=email]').fill(credentials.email);
    await viewer.locator('input[name=password]').fill(credentials.password);
    await viewer.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(viewer).toHaveURL(`${origin}/`);

    await viewer.goto(`/people/${owner.id}`);
    await expect(viewer.getByText('Follow to see activities', { exact: true })).toBeVisible();
    await expect(viewer.getByTestId('log-row')).toHaveCount(0);

    await json(viewer.request.post(`/api/v1/people/${owner.id}/follow-request`, { headers }));
    const requests = (await json(api.get('/api/v1/follow-requests?direction=incoming'))) as {
      id: string;
      user: { firstName: string; lastName: string };
    }[];
    const request = requests.find(({ user }) => user.firstName === 'Profile' && user.lastName === 'Viewer')!;
    await json(api.post(`/api/v1/follow-requests/${request.id}/accept`, { headers }));

    await viewer.goto(`/people/${owner.id}`);
    await expect(viewer.getByTestId('log-row').filter({ hasText: runName })).toBeVisible();
    await expect(viewer.getByTestId('log-row').filter({ hasText: liftName })).toContainText('Squat 100 kg × 5');
    await expect(viewer.getByRole('button', { name: 'Unfollow' })).toBeVisible();
    await expect(viewer.getByRole('link', { name: 'All best efforts' })).toHaveCount(0);
  } finally {
    await viewer.close();
  }
});
