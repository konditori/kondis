/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import type { ExerciseListDtoOutput } from '@kondis/sdk';
import type { APIResponse, BrowserContext, Page } from '@playwright/test';
import { createRun, expect, test } from '../../browser/fixtures';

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

const rowsOf = (page: Page) => page.getByTestId('log-row');
const row = (page: Page, name: string) => rowsOf(page).filter({ hasText: new RegExp(String.raw`${name}(?!\d)`) });
const firstLoad = /\/api\/v1\/people\//;
const nextPage = /\/people\/[^/]+\/activities\?.*cursor=/;

async function place(page: Page, name: string) {
  const box = await row(page, name).boundingBox();
  return { rows: await rowsOf(page).count(), top: Math.round(box?.y ?? -1) };
}

async function openLog(page: Page, path: string) {
  await page.goto(path);
  await expect(rowsOf(page)).toHaveCount(50);
  for (const count of [100, 120]) {
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await expect(rowsOf(page)).toHaveCount(count);
  }
}

/**
Opens an activity from the log, and says where its row was.
*/
async function openRun(page: Page, name: string) {
  await row(page, name).scrollIntoViewIfNeeded();
  const before = await place(page, name);
  await row(page, name).click();
  await expect(page).toHaveURL(/\/activities\//);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  return before;
}

/**
Holds the answers to matching requests until `release` is called.
*/
async function hold(page: Page, url: RegExp) {
  const { promise, resolve: release } = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    await promise;
    await route.continue();
  });
  return { asked: page.waitForRequest(url), release };
}

test.describe('going back to the log', () => {
  const day = 24 * 60 * 60_000;
  const runs = 120;
  // Signed in to an account with one run a day.
  let context: BrowserContext;
  let you: Page;
  let ownerId: string;
  // By name: `Run 1` is the newest, and its id is `ids[1]`.
  const ids: string[] = [];

  const remove = async (id: string) => {
    const response = await context.request.delete(`/api/v1/activities/${id}`, { headers });
    expect(response.ok(), await response.text()).toBe(true);
  };

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ baseURL: origin });
    const session = (await json(
      context.request.post('/api/v1/auth/login', {
        headers,
        data: { email: 'log@example.com', password: 'browser-test-password' },
      }),
    )) as { accessToken: string; user: { id: string } };
    ownerId = session.user.id;
    await context.addCookies([{ name: 'kondis_session', value: session.accessToken, url: origin }]);

    // A failed test starts a new worker, which gets here again with what the first one left.
    for (;;) {
      const left = (await json(context.request.get('/api/v1/activities?limit=100'))) as {
        activities: { id: string }[];
      };
      if (left.activities.length === 0) {
        break;
      }
      await Promise.all(left.activities.map(({ id }) => remove(id)));
    }
    const add = async (n: number) => {
      const run = (await json(
        context.request.post('/api/v1/activities', {
          headers,
          data: {
            sport: 'run',
            name: `Run ${n}`,
            description: null,
            tags: [],
            startedAt: new Date(Date.now() - n * day).toISOString(),
            timezoneOffsetMinutes: 0,
            metrics: metrics(6000, 1800),
            streams: [],
            laps: [],
          },
        }),
      )) as { id: string };
      ids[n] = run.id;
    };
    for (let n = 1; n <= runs; n += 40) {
      await Promise.all(Array.from({ length: 40 }, (_, index) => add(n + index)));
    }
  });

  test.beforeEach(async () => {
    you = await context.newPage();
  });
  test.afterEach(() => you.close());
  test.afterAll(() => context.close());

  test('returns to the same place, but starts a new visit at the top', async () => {
    const navigation = you.getByRole('navigation', { name: 'Primary navigation' });
    await openLog(you, '/you');
    const before = await openRun(you, 'Run 100');
    await you.goBack();
    await expect.poll(() => place(you, 'Run 100')).toEqual(before);
    await you.reload();
    await expect.poll(() => place(you, 'Run 100')).toEqual(before);

    await navigation.getByRole('link', { name: 'Best efforts' }).click();
    await expect(you).toHaveURL(/best-efforts/);
    await navigation.getByRole('link', { name: 'You' }).click();
    await expect(rowsOf(you)).toHaveCount(50);
    expect(await you.evaluate(() => scrollY)).toBe(0);

    // Forward works like back.
    await row(you, 'Run 20').scrollIntoViewIfNeeded();
    const forward = await place(you, 'Run 20');
    await you.goBack();
    await expect(you).toHaveURL(/best-efforts/);
    await you.goForward();
    await expect.poll(() => place(you, 'Run 20')).toEqual(forward);
  });

  test('keeps the place when the log is left while it loads', async () => {
    // Low enough for the activity page to scroll.
    await you.setViewportSize({ width: 1280, height: 400 });
    await openLog(you, '/you');
    const before = await openRun(you, 'Run 100');
    const activity = you.url();

    // Left before the person is there, and left while the rows are loading.
    for (const url of [firstLoad, nextPage]) {
      const { asked, release } = await hold(you, url);
      await you.goBack();
      await asked;
      await expect(you.getByText('Loading profile')).toBeVisible();
      await you.goForward();
      await expect(you).toHaveURL(activity);
      await expect(you.getByRole('heading', { name: 'Run 100' })).toBeVisible();
      await you.evaluate(() => scrollTo(0, 50));
      expect(await you.evaluate(() => scrollY)).toBe(50);
      const answered = you.waitForResponse(url);
      release();
      await answered;
      await you.unrouteAll({ behavior: 'wait' });
      // The log that was left does not scroll the page that is open now.
      expect(await you.evaluate(() => scrollY)).toBe(50);
    }

    await you.goBack();
    await expect.poll(() => place(you, 'Run 100')).toEqual(before);
  });

  test('stays where the person has scrolled, and loads the rest after a failure', async () => {
    await openLog(you, '/you');
    await openRun(you, 'Run 100');
    let failed = false;
    await you.route(nextPage, (route) => {
      if (failed) {
        return route.continue();
      }
      failed = true;
      return route.fulfill({ status: 503 });
    });
    await you.goBack();
    // The end of the first page, which then loads the next one.
    await expect(rowsOf(you)).toHaveCount(100);
    await expect(row(you, 'Run 50')).toBeInViewport();
    await you.unrouteAll({ behavior: 'wait' });

    await openRun(you, 'Run 50');
    const { asked, release } = await hold(you, nextPage);
    // Low enough for the page to scroll before its log is there.
    await you.setViewportSize({ width: 1280, height: 150 });
    await you.goBack();
    await asked;
    await expect.poll(() => you.evaluate(() => scrollY)).toBeGreaterThan(0);
    await you.evaluate(() => scrollTo(0, 0));
    release();
    await expect(rowsOf(you)).toHaveCount(100);
    expect(await you.evaluate(() => scrollY)).toBe(0);
  });

  test('returns to the same place on the profile of another person', async ({ page }) => {
    await json(page.request.post(`/api/v1/people/${ownerId}/follow-request`, { headers }));
    const requests = (await json(you.request.get('/api/v1/follow-requests?direction=incoming'))) as { id: string }[];
    // None when an earlier try got this far.
    await Promise.all(
      requests.map(({ id }) => json(you.request.post(`/api/v1/follow-requests/${id}/accept`, { headers }))),
    );

    await openLog(page, `/people/${ownerId}`);
    const before = await openRun(page, 'Run 100');
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/people/${ownerId}`);
    await expect.poll(() => place(page, 'Run 100')).toEqual(before);
    // The runs of the other account are not for the feed of this one.
    const unfollowed = await page.request.delete(`/api/v1/people/${ownerId}/follow`, { headers });
    expect(unfollowed.ok()).toBe(true);
  });

  test('shows renamed and deleted activities as they are now', async () => {
    await openLog(you, '/you');
    await openRun(you, 'Run 100');
    await json(you.request.put(`/api/v1/activities/${ids[100]}`, { headers, data: { name: 'Renamed run' } }));
    await remove(ids[101]);
    await you.goBack();
    await expect(row(you, 'Renamed run')).toBeInViewport();
    await expect(rowsOf(you)).toHaveCount(runs - 1);
    await expect(row(you, 'Run 100')).toHaveCount(0);
    await expect(row(you, 'Run 101')).toHaveCount(0);

    // A log that is much shorter now ends where it ends.
    await openRun(you, 'Run 99');
    await Promise.all(ids.slice(60, 100).map((id) => remove(id)));
    await you.goBack();
    await expect(row(you, `Run ${runs}`)).toBeInViewport();
    await expect(rowsOf(you)).toHaveCount(runs - 41);
  });
});

const isLog = (url: URL) => /^\/api\/v1\/people\/[^/]+\/activities$/.test(url.pathname);

test('offers to try again when the activities of a profile cannot load', async ({ page }) => {
  const name = `Retried run ${crypto.randomUUID().slice(0, 8)}`;
  await createRun(page, name, Date.now() - 60 * 60_000);
  await page.route(isLog, (route) => route.fulfill({ status: 503 }));
  await page.goto('/you');
  await expect(page.getByText('Could not load the activities.')).toBeVisible();
  await expect(page.getByText('No activities yet')).toBeHidden();

  await page.unroute(isLog);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(name)).toBeVisible();
  await expect(page.getByText('Could not load the activities.')).toBeHidden();
});
