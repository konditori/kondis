import type { ExerciseListDtoOutput } from '@kondis/sdk';
import type { APIResponse, Page, Route } from '@playwright/test';
import { expect, test } from '../../browser/fixtures';

const origin = 'http://127.0.0.1:2396';
const headers = { origin };

const ok = async (request: Promise<APIResponse>) => {
  const response = await request;
  return response.ok();
};

const json = async (request: Promise<APIResponse>): Promise<unknown> => {
  const response = await request;
  return response.json();
};

test('logs a workout, shows live progress to a follower, and publishes completed sets', async ({
  browser,
  page,
}, info) => {
  const api = page.request;
  const owner = (await json(api.get('/api/v1/auth/me'))) as { id: string };
  const credentials = { email: `strength-${crypto.randomUUID()}@example.com`, password: 'strength-test-password' };
  const registered = await api.post('/api/v1/auth/register', {
    headers,
    data: { ...credentials, firstName: 'Test', lastName: 'Follower' },
  });
  expect(registered.status()).toBe(201);
  const follower = await browser.newPage({ baseURL: origin });
  try {
    await follower.goto('/login');
    await follower.locator('input[name=email]').fill(credentials.email);
    await follower.locator('input[name=password]').fill(credentials.password);
    await follower.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(follower).toHaveURL(`${origin}/`);
    expect(await ok(follower.request.post(`/api/v1/people/${owner.id}/follow-request`, { headers }))).toBe(true);
    const request = (await json(api.get('/api/v1/follow-requests?direction=incoming'))) as { id: string }[];
    expect(await ok(api.post(`/api/v1/follow-requests/${request[0]!.id}/accept`, { headers }))).toBe(true);

    const exercises = (await json(api.get('/api/v1/strength/exercises?q=Squat'))) as ExerciseListDtoOutput;
    const squat = exercises.find(({ name }) => name === 'Squat')!;
    const baseline = crypto.randomUUID();
    const block = crypto.randomUUID();
    const startedAt = new Date(Date.now() - 3_600_000).toISOString();
    const checkedAt = new Date(Date.now() - 3_500_000).toISOString();
    expect(
      await ok(
        api.post('/api/v1/strength/workouts', {
          headers,
          data: { id: baseline, name: 'Baseline lift', startedAt },
        }),
      ),
    ).toBe(true);
    expect(
      await ok(
        api.post(`/api/v1/strength/workouts/${baseline}/ops`, {
          headers,
          data: {
            ops: [
              {
                type: 'block.upsert',
                opId: crypto.randomUUID(),
                at: startedAt,
                id: block,
                exerciseId: squat.id,
                position: 1,
              },
              {
                type: 'set.upsert',
                opId: crypto.randomUUID(),
                at: checkedAt,
                id: crypto.randomUUID(),
                blockId: block,
                position: 1,
                kind: 'working',
                weightKg: 80,
                reps: 5,
                completedAt: checkedAt,
              },
            ],
          },
        }),
      ),
    ).toBe(true);
    expect(
      await ok(api.post(`/api/v1/strength/workouts/${baseline}/finish`, { headers, data: { endedAt: checkedAt } })),
    ).toBe(true);

    await page.goto('/');
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await page.getByRole('dialog', { name: 'Record' }).getByRole('button', { name: 'Start a workout' }).click();
    await expect(page).toHaveURL(/\/train\/workout$/);
    await page.getByRole('button', { name: 'Add exercise', exact: true }).click();
    await page.getByRole('searchbox').fill('Squat');
    await page.getByRole('button', { name: 'Squat', exact: true }).click();
    const squats = page.getByRole('region', { name: 'Squat', exact: true });
    await expect(squats.getByRole('textbox', { name: 'Weight' })).toHaveValue('80');
    await squats.getByRole('textbox', { name: 'Weight' }).fill('142.5');
    await squats.getByRole('textbox', { name: 'Weight' }).press('Tab');
    await squats.getByRole('button', { name: 'Plates', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Plate calculator' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('strength-plates.png') });
    await page.getByRole('dialog', { name: 'Plate calculator' }).getByRole('button', { name: 'Close' }).click();

    // Like StrengthLog, a set that would beat the bests shows PR before it is done, and keeps it after.
    // A second set with the same weight and reps would not beat the first, so it gets none.
    await squats.getByRole('button', { name: 'Set', exact: true }).click();
    await expect(squats.getByRole('textbox', { name: 'Weight' })).toHaveCount(2);
    await expect(squats.getByText('PR', { exact: true })).toHaveCount(1);
    await squats.screenshot({ path: info.outputPath('strength-pending-record.png') });
    await squats.getByRole('button', { name: 'Mark set done', exact: true }).first().click();
    await expect(squats.getByText('PR', { exact: true })).toHaveCount(1);
    // Like StrengthLog, each Warm-up tap adds one empty warm-up set.
    await squats.getByRole('button', { name: 'Warm-up', exact: true }).click();
    await expect(squats.getByRole('textbox', { name: 'Weight' })).toHaveCount(3);
    await page.screenshot({ path: info.outputPath('strength-workout.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: info.outputPath('strength-workout-phone.png') });
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(follower.getByText('142.5 kg × 5', { exact: true })).toBeVisible();
    await follower.getByText('142.5 kg × 5', { exact: true }).click();
    await expect(follower).toHaveURL(/\/train\/live\//);

    await page.getByRole('button', { name: 'Finish workout', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Squat check-in');
    await page.getByRole('button', { name: 'Save workout', exact: true }).click();
    await page.getByRole('button', { name: 'Remove open sets and save' }).click();
    await expect(page).toHaveURL(/\/activities\//);
    await expect(page.getByRole('heading', { name: 'Squat check-in' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('strength-finished.png') });
    await expect(follower.getByRole('link', { name: 'View finished workout' })).toBeVisible();
    await follower.goto('/');
    await expect(follower.getByRole('link', { name: 'Squat check-in' })).toBeVisible();

    await page.goto(`/train/exercises/${squat.id}`);
    await expect(page.getByRole('heading', { name: 'Squat', level: 1 })).toBeVisible();
    await page.screenshot({ path: info.outputPath('strength-exercise.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: info.outputPath('strength-exercise-phone.png'), fullPage: true });
  } finally {
    const current = (await json(api.get('/api/v1/strength/workouts/active'))) as {
      active?: { workout: { id: string } };
    };
    if (current.active) {
      await api.delete(`/api/v1/strength/workouts/${current.active.workout.id}`, { headers });
    }
    await follower.close();
  }
});

test('says so when the server does not answer the start of a workout', async ({ page, context }) => {
  const api = page.request;
  const current = (await json(api.get('/api/v1/strength/workouts/active'))) as {
    active?: { workout: { id: string } };
  };
  if (current.active) {
    await api.delete(`/api/v1/strength/workouts/${current.active.workout.id}`, { headers });
  }
  // Hold the start request, like a server that never answers it.
  const gate = Promise.withResolvers<void>();
  const hold = async (route: Route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    await gate.promise;
    try {
      await route.abort();
    } catch (error) {
      // The browser already gave up on the request.
      if (!(error instanceof Error) || !error.message.includes('Route is already handled')) {
        throw error;
      }
    }
  };
  await context.route('**/api/v1/strength/workouts', hold);
  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    const record = page.getByRole('dialog', { name: 'Record' });
    const start = record.getByRole('button', { name: 'Start a workout', exact: true });
    await start.click();
    await expect(record.getByRole('alert')).toHaveText("The server didn't respond in time. Try again.", {
      timeout: 40_000,
    });
    await expect(start).toBeEnabled();
    await expect(page).toHaveURL(/\/$/);
  } finally {
    gate.resolve();
    await context.unroute('**/api/v1/strength/workouts', hold);
  }
});

const startWorkout = async (page: Page) => {
  const current = (await json(page.request.get('/api/v1/strength/workouts/active'))) as {
    active?: { workout: { id: string } };
  };
  if (current.active) {
    await page.request.delete(`/api/v1/strength/workouts/${current.active.workout.id}`, { headers });
  }
  const id = crypto.randomUUID();
  const data = { id, name: 'Leg day', startedAt: new Date().toISOString() };
  expect(await ok(page.request.post('/api/v1/strength/workouts', { headers, data }))).toBe(true);
  return id;
};

test('goes home when the open workout is discarded on another device', async ({ page }) => {
  const id = await startWorkout(page);
  const connected = page.waitForEvent('websocket', (socket) => socket.url().includes('/events'));
  await page.goto('/train/workout');
  await connected;

  expect(await ok(page.request.delete(`/api/v1/strength/workouts/${id}`, { headers }))).toBe(true);
  await expect(page).toHaveURL(`${origin}/`);
});

test('goes home when the workout was discarded while the page was offline', async ({ browser, context, page }) => {
  const id = await startWorkout(page);
  // No events, as for a phone that slept.
  await page.routeWebSocket(/\/events/, () => {});
  await page.goto('/train/workout');
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
  const other = await browser.newContext({ baseURL: origin, storageState: await context.storageState() });
  try {
    await context.setOffline(true);
    expect(await ok(other.request.delete(`/api/v1/strength/workouts/${id}`, { headers }))).toBe(true);
    await page.getByRole('button', { name: 'Pause' }).first().click();
    await expect(page.getByText('Saving when online')).toBeVisible();
    await expect(page).toHaveURL(/\/train\/workout$/);

    await context.setOffline(false);
    await expect(page).toHaveURL(`${origin}/`);
  } finally {
    await other.close();
  }
});

test('keeps the workout and its edits while a proxy answers 404', async ({ page }) => {
  const id = await startWorkout(page);
  const path = `**/api/v1/strength/workouts/${id}**`;
  try {
    await page.goto('/train/workout');
    await expect(page.locator('html[data-hydrated]')).toBeAttached();
    await page.route(path, (route) =>
      route.fulfill({ status: 404, contentType: 'text/plain', body: '404 page not found' }),
    );
    const refused = page.waitForResponse((response) => response.url().endsWith('/ops') && response.status() === 404);
    await page.getByRole('button', { name: 'Pause' }).first().click();
    await refused;
    await expect(page.getByText('Saving when online')).toBeVisible();
    // Longer than it takes to look for the workout after the refused edit.
    await page.waitForTimeout(1000);
    await expect(page).toHaveURL(/\/train\/workout$/);

    await page.unroute(path);
    await expect
      .poll(async () => {
        const { workout } = (await json(page.request.get(`/api/v1/strength/workouts/${id}`))) as {
          workout: { pausedAt: string | null };
        };
        return workout.pausedAt;
      })
      .not.toBeNull();
    await expect(page).toHaveURL(/\/train\/workout$/);
  } finally {
    await page.request.delete(`/api/v1/strength/workouts/${id}`, { headers });
  }
});

test('leaves a workout discarded here once, also when the answer is slow', async ({ page }) => {
  const id = await startWorkout(page);
  const event = Promise.withResolvers<void>();
  page.on('websocket', (socket) => {
    socket.on('framereceived', ({ payload }) => {
      if (String(payload).includes('"discarded"')) {
        event.resolve();
      }
    });
  });
  const connected = page.waitForEvent('websocket', (socket) => socket.url().includes('/events'));
  await page.goto('/train/workout');
  await connected;
  await page.route(`**/api/v1/strength/workouts/${id}`, async (route) => {
    if (route.request().method() !== 'DELETE') {
      await route.fallback();
      return;
    }
    // The event about the discard arrives long before the answer to it.
    const response = await route.fetch();
    await event.promise;
    await page.waitForTimeout(500);
    await route.fulfill({ response });
  });
  page.on('dialog', (dialog) => dialog.accept());
  const before = await page.evaluate(() => history.length);
  const answered = page.waitForResponse((response) => response.request().method() === 'DELETE');
  await page.getByRole('button', { name: 'Discard workout' }).click();
  await answered;
  await expect(page).toHaveURL(`${origin}/`);
  // Longer than a second visit to the home page would take.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
});
