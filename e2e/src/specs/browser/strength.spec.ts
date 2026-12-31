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
    const plates = page.getByRole('dialog', { name: 'Plate calculator' });
    await expect(plates).toBeVisible();
    await page.screenshot({ path: info.outputPath('strength-plates.png') });
    // The server takes 0 to 2000 kg.
    for (const weight of ['14250', '-5']) {
      await plates.getByRole('textbox', { name: 'Weight' }).fill(weight);
      await expect(plates.getByRole('button', { name: 'Update set' })).toBeDisabled();
    }
    await plates.getByRole('textbox', { name: 'Weight' }).fill('142.5');
    await expect(plates.getByRole('button', { name: 'Update set' })).toBeEnabled();
    await plates.getByRole('button', { name: 'Close' }).click();

    // Like StrengthLog, a set that would beat the bests shows PR before it is done, and keeps it after.
    // A second set with the same weight and reps would not beat the first, so it gets none.
    await squats.getByRole('button', { name: 'Set', exact: true }).click();
    await expect(squats.getByRole('textbox', { name: 'Weight' })).toHaveCount(2);
    await expect(squats.getByText('PR', { exact: true })).toHaveCount(1);
    await squats.screenshot({ path: info.outputPath('strength-pending-record.png') });
    await squats.getByRole('button', { name: 'Set 1, Personal record, Mark set done', exact: true }).click();
    await expect(squats.getByText('PR', { exact: true })).toHaveCount(1);
    // Like StrengthLog, each Warm-up tap adds one empty warm-up set.
    await squats.getByRole('button', { name: 'Warm-up', exact: true }).click();
    await expect(squats.getByRole('textbox', { name: 'Weight' })).toHaveCount(3);
    await page.screenshot({ path: info.outputPath('strength-workout.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: info.outputPath('strength-workout-phone.png') });
    await page.setViewportSize({ width: 1280, height: 720 });
    const live = follower.locator('.live-strength-card');
    await expect(live.getByText('Live', { exact: true })).toBeVisible();
    await expect(live.locator('.stat-volume')).toContainText('712.5');
    // The set just done, written on the bar it was lifted with.
    await expect(live.getByText('142.5 kg × 5', { exact: true })).toBeVisible();
    await live.screenshot({ path: info.outputPath('strength-live-card.png') });
    await live.getByRole('link', { name: 'Heaviest Squat yet: 142.5 kg × 5' }).click();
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
  // The page gives up after twenty seconds, or two here.
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (milliseconds) => timeout(milliseconds / 10);
  });
  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    const record = page.getByRole('dialog', { name: 'Record' });
    const start = record.getByRole('button', { name: 'Start a workout', exact: true });
    await start.click();
    await expect(record.getByRole('alert')).toHaveText("The server didn't respond in time. Try again.");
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

test('steps a set in pounds from the weight just typed', async ({ page }) => {
  const id = await startWorkout(page);
  try {
    const [exercise] = (await json(page.request.get('/api/v1/strength/exercises?q=Squat'))) as ExerciseListDtoOutput;
    const blockId = crypto.randomUUID();
    const op = () => ({ opId: crypto.randomUUID(), at: new Date().toISOString(), position: 1 });
    const ops = [
      { ...op(), type: 'block.upsert', id: blockId, exerciseId: exercise!.id },
      { ...op(), type: 'set.upsert', id: crypto.randomUUID(), blockId, kind: 'working', enteredUnit: 'lb' },
    ];
    expect(await ok(page.request.post(`/api/v1/strength/workouts/${id}/ops`, { headers, data: { ops } }))).toBe(true);
    await page.goto('/train/workout');
    // The page loads the workout once more when it gets its events, which empties a field being typed in.
    await page.waitForLoadState('networkidle');
    const weight = page.getByRole('textbox', { name: 'Weight' });
    await weight.fill('100');
    await weight.press('ArrowUp');
    await expect(weight).toHaveValue('105');
    await weight.fill('110');
    await weight.press('ArrowDown');
    await expect(weight).toHaveValue('105');
    const reps = page.getByRole('textbox', { name: 'Reps' });
    await reps.fill('8');
    await reps.press('ArrowDown');
    await expect(reps).toHaveValue('7');
  } finally {
    await page.request.delete(`/api/v1/strength/workouts/${id}`, { headers });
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

/**
Starts a workout with one exercise of three sets.
*/
const startSets = async (page: Page) => {
  const id = await startWorkout(page);
  const [exercise] = (await json(page.request.get('/api/v1/strength/exercises?q=Squat'))) as ExerciseListDtoOutput;
  const blockId = crypto.randomUUID();
  const send = async (...ops: object[]) => {
    const data = { ops: ops.map((op) => ({ opId: crypto.randomUUID(), at: new Date().toISOString(), ...op })) };
    expect(await ok(page.request.post(`/api/v1/strength/workouts/${id}/ops`, { headers, data }))).toBe(true);
  };
  const sets = [1, 2, 3].map((position) => ({
    type: 'set.upsert',
    id: crypto.randomUUID(),
    blockId,
    position,
    kind: 'working',
    weightKg: 100,
    reps: 5,
  }));
  await send({ type: 'block.upsert', id: blockId, exerciseId: exercise!.id, position: 1 }, ...sets);
  return { id, sets, send };
};
const setMenu = (page: Page, set: number) => page.getByRole('button', { name: 'Set options' }).nth(set - 1);

test('opens the menu of a set with the mouse and the keyboard, the first time and again', async ({ page }) => {
  const { id } = await startSets(page);
  try {
    const menu = page.getByRole('menu');
    const open = [
      () => setMenu(page, 1).click(),
      // As a screen reader does, without a pointer.
      () => setMenu(page, 1).evaluate((button: HTMLElement) => button.click()),
      ...['Enter', 'Space', 'ArrowDown'].map((key) => () => setMenu(page, 1).press(key)),
    ];
    for (const act of open) {
      // The page makes the menu when it is first opened, so each way gets a new page.
      await page.goto('/train/workout');
      for (const time of ['first', 'second']) {
        const button = setMenu(page, 1);
        await expect(button, time).toHaveAttribute('aria-haspopup', 'menu');
        await expect(button, time).toHaveAttribute('aria-expanded', 'false');
        await act();
        await expect(menu, time).toBeVisible();
        // The page behind a menu is hidden from screen readers, so this looks for the button by its place.
        const opened = page.locator('.menu-button[aria-expanded="true"]');
        await expect(opened, time).toHaveAttribute('aria-controls', (await menu.getAttribute('id'))!);
        await expect.poll(() => menu.evaluate((node) => node.contains(document.activeElement)), time).toBe(true);
        await page.keyboard.press('Escape');
        await expect(menu, time).toBeHidden();
        await expect(button, time).toBeFocused();
      }
    }
    // Pressing the button of another set closes the open menu, and pressing it again opens its own.
    const other = (await setMenu(page, 1).boundingBox())!;
    const press = () => page.mouse.click(other.x + other.width / 2, other.y + other.height / 2);
    await setMenu(page, 2).click();
    await expect(menu).toBeVisible();
    await press();
    await expect(menu).toBeHidden();
    await press();
    await page.getByRole('menuitemcheckbox', { name: 'Fail' }).click();
    await expect(page.getByRole('listitem').first().getByText('Fail')).toBeVisible();
    await expect(page.getByRole('main').getByText('Fail')).toHaveCount(1);
  } finally {
    await page.request.delete(`/api/v1/strength/workouts/${id}`, { headers });
  }
});

test('keeps an open menu in step with another device', async ({ page }) => {
  const { id, sets, send } = await startSets(page);
  try {
    const connected = page.waitForEvent('websocket', (socket) => socket.url().includes('/events'));
    await page.goto('/train/workout');
    await connected;
    await page.waitForLoadState('networkidle');
    await setMenu(page, 3).click();
    const kind = (name: string) => page.getByRole('menuitemradio', { name });
    await expect(kind('Working set')).toBeChecked();
    await send({ ...sets[2], kind: 'warmup' });
    await expect(kind('Warm-up set')).toBeChecked();
    await send({ type: 'set.delete', id: sets[2]!.id });
    await expect(page.getByRole('menu')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Set options' })).toHaveCount(2);
  } finally {
    await page.request.delete(`/api/v1/strength/workouts/${id}`, { headers });
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('opens the menu of a set when the finger lifts', async ({ page }) => {
    const { id } = await startSets(page);
    try {
      await page.goto('/train/workout');
      const menu = page.getByRole('menu');
      for (const set of [1, 1, 3]) {
        await setMenu(page, set).dispatchEvent('pointerdown', { pointerType: 'touch', bubbles: true });
        // Longer than it takes to make the menu.
        await page.waitForTimeout(300);
        await expect(menu).toBeHidden();
        await setMenu(page, set).tap();
        await expect(menu).toBeVisible();
        const box = (await menu.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
        await page.touchscreen.tap(5, 400);
        await expect(menu).toBeHidden();
      }
    } finally {
      await page.request.delete(`/api/v1/strength/workouts/${id}`, { headers });
    }
  });
});

test('shows edits that were never sent once after opening the workout again', async ({ page }) => {
  const { id } = await startSets(page);
  // Also keeps the page from loading the workout again, which would show the edits too.
  const path = `**/api/v1/strength/workouts/${id}**`;
  try {
    await page.goto('/train/workout');
    await page.route(path, (route) => route.abort());
    const row = page.getByRole('listitem');
    await page.getByRole('button', { name: 'Set', exact: true }).click();
    await row.nth(1).getByRole('textbox', { name: 'Reps' }).fill('8');
    await row.nth(1).getByRole('textbox', { name: 'Reps' }).press('Enter');
    await expect(page.getByText('Saving when online')).toBeVisible();

    await page.goto('/train/workout');
    await expect(row).toHaveCount(4);
    // Made on top of the edits from before.
    await page.getByRole('button', { name: 'Set', exact: true }).click();
    await expect(row).toHaveCount(5);
    await expect(row.nth(1).getByRole('textbox', { name: 'Reps' })).toHaveValue('8');
    await page.unroute(path);
    await expect
      .poll(async () => {
        const { workout } = (await json(page.request.get(`/api/v1/strength/workouts/${id}`))) as {
          workout: { blocks: { sets: { reps: number | null; completedAt: string | null }[] }[] };
        };
        return workout.blocks.map(({ sets }) => sets.map(({ reps, completedAt }) => `${reps} ${completedAt !== null}`));
      })
      .toEqual([['5 false', '8 true', '5 false', '5 false', '5 false']]);
    await expect(row).toHaveCount(5);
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

const leaveByLink = async (page: Page) => {
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('link', { name: 'You', exact: true }).click();
  await expect(page).not.toHaveTitle(/^Leg day/);
};

const leaveByBack = async (page: Page) => {
  await page.goBack();
  await expect(page).not.toHaveTitle(/^Leg day/);
};

/**
Goes back to a page that is slower than the answer about the workout.
*/
const leaveSlowly = async (page: Page) => {
  const answered = page.waitForResponse((response) => response.url().endsWith('/finish'));
  await page.route(/\/__data\.json/, async (route) => {
    await answered;
    await page.waitForTimeout(500);
    await route.continue();
  });
  await page.goBack();
  await expect(page).toHaveURL(`${origin}/best-efforts`);
  await expect(page).toHaveTitle(/^Leg day/);
};

const notSaved = 'The workout was not saved. Check your connection and try again.';
const maybeNotSaved =
  'The workout may not have been saved. Check your connection, and finish it again if it is still in progress.';

/**
Opens a workout from the page `from`, saves it with one done set, and leaves the page before `answer` deals with the request.
Resolves to the messages, which the page shows after that.
*/
async function leaveWhileSaving(page: Page, answer: (route: Route) => Promise<void>, leave = leaveByLink, from = '/') {
  const id = await startWorkout(page);
  const exercises = (await json(page.request.get('/api/v1/strength/exercises?q=Squat'))) as ExerciseListDtoOutput;
  const blockId = crypto.randomUUID();
  const at = new Date().toISOString();
  const op = () => ({ opId: crypto.randomUUID(), at });
  const set = { id: crypto.randomUUID(), blockId, position: 1, kind: 'working', weightKg: 80, reps: 5 };
  const ops = [
    { ...op(), type: 'block.upsert', id: blockId, exerciseId: exercises[0]!.id, position: 1 },
    { ...op(), type: 'set.upsert', ...set, completedAt: at },
  ];
  expect(await ok(page.request.post(`/api/v1/strength/workouts/${id}/ops`, { headers, data: { ops } }))).toBe(true);

  const messages: string[] = [];
  page.on('dialog', async (dialog) => {
    messages.push(dialog.message());
    await dialog.accept();
  });
  const saving = Promise.withResolvers<void>();
  const left = Promise.withResolvers<void>();
  await page.route(`**/api/v1/strength/workouts/${id}/finish`, async (route) => {
    saving.resolve();
    await left.promise;
    await answer(route);
  });

  await page.goto(from);
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await page.getByRole('link', { name: /Workout in progress/ }).click();
  await expect(page).toHaveURL(/\/train\/workout$/);
  await page.getByRole('button', { name: 'Finish workout', exact: true }).click();
  await page.getByRole('button', { name: 'Save workout', exact: true }).click();
  await saving.promise;
  await leave(page);
  left.resolve();
  return { id, messages };
}

/**
The page asks for the workout when saving it failed.
*/
const asksForWorkout = (page: Page) =>
  page.waitForResponse(
    (response) => response.request().method() === 'GET' && /\/strength\/workouts\/[\da-f-]{36}$/.test(response.url()),
  );

const statusOf = async (page: Page, id: string) => {
  const { workout } = (await json(page.request.get(`/api/v1/strength/workouts/${id}`))) as {
    workout: { status: string };
  };
  return workout.status;
};

const refuse = (route: Route) => route.fulfill({ status: 503, json: { message: 'Unavailable', statusCode: 503 } });

test.describe('when the page is left while the workout is being saved', () => {
  test.afterEach(async ({ page }) => {
    const current = (await json(page.request.get('/api/v1/strength/workouts/active'))) as {
      active?: { workout: { id: string } };
    };
    if (current.active) {
      await page.request.delete(`/api/v1/strength/workouts/${current.active.workout.id}`, { headers });
    }
  });

  for (const [way, leave, from] of [
    ['by back', leaveByBack, '/'],
    ['by a link', leaveByLink, '/'],
    // The home page keeps its feed, so it would be there at once.
    ['for a page that is still loading', leaveSlowly, '/best-efforts'],
  ] as const) {
    test(`says once that it failed, after leaving ${way}`, async ({ page }) => {
      const { id, messages } = await leaveWhileSaving(page, refuse, leave, from);
      await expect.poll(() => messages).toEqual([notSaved]);
      // Longer than a second message would take.
      await page.waitForTimeout(1000);
      expect(messages).toEqual([notSaved]);
      expect(await statusOf(page, id)).toBe('active');
    });
  }

  test('only says that it may have failed when the server cannot be asked', async ({ page }) => {
    const { messages } = await leaveWhileSaving(page, async (route) => {
      await page.route(/\/strength\/workouts\/[\da-f-]{36}$/, (question) => question.abort('internetdisconnected'));
      await route.abort('internetdisconnected');
    });
    await expect.poll(() => messages).toEqual([maybeNotSaved]);
    await page.waitForTimeout(1000);
    expect(messages).toEqual([maybeNotSaved]);
  });

  test('says nothing when it was saved and only the answer was lost', async ({ page }) => {
    const asked = asksForWorkout(page);
    const { id, messages } = await leaveWhileSaving(page, async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort('connectionreset');
    });
    await asked;
    await page.waitForTimeout(1000);
    expect(messages).toEqual([]);
    expect(await statusOf(page, id)).toBe('finished');
  });

  test('says nothing when it was discarded on another device', async ({ page }) => {
    const asked = asksForWorkout(page);
    const { messages } = await leaveWhileSaving(page, async (route) => {
      const { pathname } = new URL(route.request().url());
      expect(await ok(page.request.delete(pathname.replace(/\/finish$/, ''), { headers }))).toBe(true);
      await route.continue();
    });
    const answer = await asked;
    expect(answer.status()).toBe(404);
    await page.waitForTimeout(1000);
    expect(messages).toEqual([]);
  });

  test('says nothing when saving was only slow', async ({ page }) => {
    const saved = page.waitForResponse((response) => response.url().endsWith('/finish'));
    const { id, messages } = await leaveWhileSaving(page, async (route) => {
      await page.waitForTimeout(1500);
      await route.continue();
    });
    const answer = await saved;
    expect(answer.ok()).toBe(true);
    await page.waitForTimeout(1000);
    expect(messages).toEqual([]);
    expect(await statusOf(page, id)).toBe('finished');
  });
});
