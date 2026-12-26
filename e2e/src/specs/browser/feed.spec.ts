/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import type { LiveActivityDtoOutput } from '@kondis/sdk';
import { devices, type Page } from '@playwright/test';
import { expect, test } from '../../browser/fixtures';

const headers = { origin: 'http://127.0.0.1:2396' };
const day = 24 * 60 * 60_000;

async function createRun(page: Page, name: string, startedAt: number) {
  const response = await page.request.post('/api/v1/activities', {
    headers,
    data: {
      sport: 'run',
      name,
      description: null,
      tags: [],
      startedAt: new Date(startedAt).toISOString(),
      timezoneOffsetMinutes: 0,
      metrics: {
        elapsedTime: 1800,
        movingTime: 1800,
        distance: 6000,
        elevationGain: null,
        elevationLoss: null,
        avgSpeed: null,
        maxSpeed: null,
        avgHr: null,
        maxHr: null,
        avgCadence: null,
        maxCadence: null,
        avgPower: null,
        maxPower: null,
        normalizedPower: null,
        calories: null,
      },
      streams: [],
      laps: [],
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/**
One run a day, the newest with number 1.
*/
async function createRuns(page: Page, count = 24) {
  const numbers = Array.from({ length: count }, (_, index) => index + 1);
  await Promise.all(
    numbers.map((number) =>
      createRun(page, `${number === count ? 'Oldest' : 'Daily'} run ${number}`, Date.now() - number * day),
    ),
  );
}

async function openFeed(page: Page) {
  const connected = page.waitForEvent('websocket', (socket) => socket.url().includes('/events'));
  await page.goto('/');
  await connected;
}

const requests = (page: Page, matches: (url: URL) => boolean) => {
  const seen: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (matches(url)) {
      seen.push(url.pathname + url.search);
    }
  });
  return seen;
};

test('shows new activities at once and leaves older ones to scrolling', async ({ page }) => {
  await createRuns(page);
  await openFeed(page);
  const cards = page.locator('.activity-card');
  await expect(cards).toHaveCount(20);
  const feeds = requests(page, (url) => url.pathname === '/api/v1/feed');

  await expect(async () => {
    // The socket may still be connecting when the page asks for its first events.
    await createRun(page, 'Older than the first page', Date.now() - 23.5 * day);
    await createRun(page, 'Fresh run', Date.now());
    await expect(cards.first()).toContainText('Fresh run', { timeout: 3000 });
  }).toPass();
  await expect(cards.first()).toContainText('Browser Test');
  await expect(page.getByText('Older than the first page')).toHaveCount(0);
  expect(feeds.length).toBeLessThan(5);

  await cards.last().scrollIntoViewIfNeeded();
  await expect(page.getByText('Older than the first page').first()).toBeAttached();
  await expect(page.getByText('Oldest run 24')).toBeAttached();
});

test('keeps the feed short while an empty account imports its history', async ({ page }) => {
  await openFeed(page);
  const cards = page.locator('.activity-card');
  await expect(async () => {
    // The socket may still be connecting when the page asks for its first events.
    await createRun(page, 'Fresh run', Date.now());
    await expect(cards.first()).toContainText('Fresh run', { timeout: 3000 });
  }).toPass();

  await createRuns(page, 70);
  // Every card left has been refreshed, so it has what the events leave out.
  await expect
    .poll(async () => {
      const count = await cards.count();
      return count >= 20 && count <= 50 && count === (await cards.filter({ hasText: 'Browser Test' }).count());
    })
    .toBe(true);

  await expect(async () => {
    await cards.last().scrollIntoViewIfNeeded();
    await expect(page.getByText('Oldest run 70')).toBeAttached({ timeout: 500 });
  }).toPass();
  await expect(cards.filter({ hasText: / run \d/ })).toHaveCount(70);
});

test('keeps loading while the end of the feed is in view', async ({ page }) => {
  await createRuns(page, 39);
  await openFeed(page);
  const cards = page.locator('.activity-card');
  await expect(cards).toHaveCount(20);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(cards).toHaveCount(39);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));

  // The last page is loaded again when older activities arrive, and then it has one card to add.
  const imported = Promise.withResolvers<void>();
  const reload = page.waitForRequest((request) => request.url().includes('/api/v1/feed?cursor='));
  await page.route(/\/api\/v1\/feed\?cursor=/, async (route) => {
    await imported.promise;
    await route.continue();
  });
  await createRun(page, 'Imported run 40', Date.now() - 40 * day);
  await reload;
  await Promise.all(
    Array.from({ length: 30 }, (_, index) => index + 41).map((number) =>
      createRun(page, `Imported run ${number}`, Date.now() - number * day),
    ),
  );
  imported.resolve();
  await expect(cards).toHaveCount(60);
});

const activityLoads = (page: Page) => requests(page, (url) => /^\/activities\/[^/]+\/__data\.json$/.test(url.pathname));

for (const { path, link } of [
  { path: '/', link: '.activity-card a[href^="/activities/"]' },
  { path: '/you', link: '[data-testid=log-row]' },
]) {
  test(`loads an activity on ${path} when it is pressed, not when the pointer rests on it`, async ({ page }) => {
    await createRuns(page);
    await page.goto(path);
    const links = page.locator(link);
    await expect(links.first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    const loads = activityLoads(page);

    for (const index of [0, 4, 8]) {
      await links.nth(index).hover();
      await page.waitForTimeout(250);
    }
    expect(loads).toEqual([]);

    const href = await links.nth(8).getAttribute('href');
    await page.mouse.down();
    await expect.poll(() => loads.length).toBe(1);
    await page.mouse.up();
    await expect(page).toHaveURL(href!);
    expect(loads).toHaveLength(1);
  });

  test(`loads an activity on ${path} when it is opened, not when a finger scrolls it`, async ({
    page: owner,
    authState,
    browser,
  }) => {
    await createRuns(owner);
    const context = await browser.newContext({
      ...devices['Pixel 7'],
      baseURL: 'http://127.0.0.1:2396',
      storageState: authState,
    });
    try {
      const page = await context.newPage();
      await page.goto(path);
      const links = page.locator(link);
      await expect(links.first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      const loads = activityLoads(page);

      const target = links.nth(1);
      await target.dispatchEvent('touchstart');
      await page.waitForTimeout(500);
      expect(loads).toEqual([]);

      const href = await target.getAttribute('href');
      await target.tap();
      await expect(page).toHaveURL(href!);
      expect(loads).toHaveLength(1);
    } finally {
      await context.close();
    }
  });
}

test('renders the feed so that it preloads on the press', async ({ page: owner, authState, browser }) => {
  await createRuns(owner, 1);
  const context = await browser.newContext({
    baseURL: 'http://127.0.0.1:2396',
    storageState: authState,
    javaScriptEnabled: false,
  });
  try {
    const page = await context.newPage();
    await page.goto('/');
    const list = page.locator('[data-sveltekit-preload-code]:has(.activity-card)');
    await expect(list).toHaveAttribute('data-sveltekit-preload-code', 'hover');
    await expect(list).toHaveAttribute('data-sveltekit-preload-data', 'tap');
  } finally {
    await context.close();
  }
});

test('opens a result that is clicked right after typing', async ({ page }) => {
  await createRuns(page);
  await page.goto('/');
  await page.locator('[data-search-toggle]').first().click();
  const field = page.getByRole('textbox', { name: 'Search activities' });
  await field.fill('dail');
  await expect(page).toHaveURL('/?search=dail');
  const result = page.getByRole('heading', { name: 'Daily run 2', exact: true });
  await expect(result).toBeVisible();
  // The activity is still loading when the search would change the address.
  await page.route(/\/activities\/.*__data\.json/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });

  await field.press('y');
  await result.click();
  await expect(page).toHaveURL(/\/activities\//);
});

test('searches without loading the page again, and keeps the search in the address', async ({ page }) => {
  await createRuns(page);
  await page.goto('/');
  await expect(page.locator('.activity-card')).toHaveCount(20);
  const loads = requests(page, (url) => url.pathname.endsWith('__data.json'));
  const field = page.getByRole('textbox', { name: 'Search activities' });
  const cards = page.locator('.activity-card');
  await page.locator('[data-search-toggle]').first().click();

  await field.pressSequentially('oldest ', { delay: 20 });
  await expect(page).toHaveURL('/?search=oldest');
  await expect(cards).toHaveCount(1);
  await expect(field).toHaveValue('oldest ');
  expect(loads).toEqual([]);

  await page.getByRole('link', { name: 'Oldest run 24' }).click();
  await expect(page).toHaveURL(/\/activities\//);
  await page.goBack();
  await expect(page).toHaveURL('/?search=oldest');
  await expect(cards).toHaveCount(1);
  await expect(field).toHaveValue('oldest');

  await page.reload();
  await expect(cards).toHaveCount(1);
  await expect(field).toHaveValue('oldest');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page).toHaveURL('/');
  await expect(cards).toHaveCount(20);
  await expect(field).toBeFocused();
});

test('follows a live recording without fetching its route for every batch of points', async ({ page }) => {
  const created = await page.request.post('/api/v1/live-activities', {
    headers,
    data: { clientSessionId: crypto.randomUUID(), sport: 'run', startedAt: new Date().toISOString() },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as LiveActivityDtoOutput;
  const append = async (from: number) => {
    const response = await page.request.post(`/api/v1/live-activities/${id}/points`, {
      headers,
      data: {
        elapsedSeconds: from + 9,
        distanceMeters: (from + 9) * 10,
        points: Array.from({ length: 10 }, (_, index) => ({
          sequence: from + index,
          recordedAt: new Date().toISOString(),
          latitude: 57.7 + (from + index) / 10_000,
          longitude: 11.9,
          accuracyMeters: 5,
        })),
      },
    });
    expect(response.status()).toBe(201);
  };
  try {
    await append(1);
    await openFeed(page);
    const card = page.locator('.live-activity-card');
    await expect(card).toContainText('0.10');
    // Connecting refreshes the list once more.
    await page.waitForTimeout(1000);
    const refreshes = requests(page, (url) => url.pathname === '/api/v1/live-activities');

    // The first batch fetches the route. The answer does not take the card back to before the second one.
    const answered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route(
      '/api/v1/live-activities',
      async (route) => {
        const response = await route.fetch();
        answered.resolve();
        await release.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const received = page.waitForResponse('/api/v1/live-activities');
    await append(11);
    await answered.promise;
    await append(21);
    await expect(card).toContainText('0.30');
    release.resolve();
    const refreshed = await received;
    await refreshed.finished();
    await page.waitForTimeout(500);
    await expect(card).toContainText('0.30');

    for (let batch = 3; batch <= 5; batch++) {
      await append(batch * 10 + 1);
      await expect(card).toContainText(`0.${batch + 1}0`);
    }
    expect(refreshes.length).toBeLessThanOrEqual(1);
  } finally {
    await page.request.delete(`/api/v1/live-activities/${id}`, { headers });
  }
});

test('takes a recording off the feed when it ends, also one without points', async ({ page }) => {
  for (const points of [1, 0]) {
    const created = await page.request.post('/api/v1/live-activities', {
      headers,
      data: { clientSessionId: crypto.randomUUID(), sport: 'run', startedAt: new Date().toISOString() },
    });
    const { id } = (await created.json()) as LiveActivityDtoOutput;
    const url = `/api/v1/live-activities/${id}`;
    try {
      if (points > 0) {
        const point = {
          sequence: 1,
          recordedAt: new Date().toISOString(),
          latitude: 57.7,
          longitude: 11.9,
          accuracyMeters: 5,
        };
        const data = { elapsedSeconds: 1, distanceMeters: 1, points: [point] };
        const added = await page.request.post(`${url}/points`, { headers, data });
        expect(added.status()).toBe(201);
      }
      const connected = page.waitForEvent('websocket');
      await openFeed(page);
      await connected;
      // Connecting refreshes the list once more.
      await page.waitForTimeout(1000);
      const card = page.locator('.live-activity-card');
      const setState = async (status: 'paused' | 'recording' | 'ended') => {
        const data = { status, elapsedSeconds: 2, distanceMeters: 2 };
        const changed = await page.request.patch(url, { headers, data });
        expect(changed.status()).toBe(200);
      };

      await expect(card).toContainText('Live');
      await setState('paused');
      await expect(card).toContainText('Paused');
      await setState('recording');
      await expect(card).toContainText('Live');
      await setState('ended');
      await expect(card).toHaveCount(0);
    } finally {
      await page.request.delete(url, { headers });
    }
  }
});
