import type { LiveActivityDtoOutput } from '@kondis/sdk';
import { devices, type Page, type WebSocketRoute } from '@playwright/test';
import { createRun, drawnCards, expect, listActivities, test } from '../../browser/fixtures';

const headers = { origin: 'http://127.0.0.1:2396' };
const day = 24 * 60 * 60_000;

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

test('searches the feed from another page', async ({ page }) => {
  await createRuns(page);
  await page.goto('/people');
  await page.locator('[data-search-toggle]').first().click();
  const field = page.getByRole('textbox', { name: 'Search activities' });
  await field.fill('oldest & run');
  await field.press('Enter');
  await expect(page).toHaveURL('/?search=oldest%20%26%20run');
  await expect(field).toHaveValue('oldest & run');

  await field.fill('oldest');
  await expect(page.locator('.activity-card')).toHaveCount(1);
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

test('does not say how many activities a search found before it knows', async ({ page }) => {
  await createRuns(page);
  const answer = Promise.withResolvers<void>();
  await page.route(isSearch, async (route) => {
    await answer.promise;
    await route.continue();
  });
  const main = page.getByRole('main');
  const found = main.getByText(/activit(y|ies) found$/);
  const none = main.getByRole('heading', { name: 'No matching activities' });
  const cards = page.locator('.activity-card');

  // Also in the page as the server sends it.
  const sent = await page.request.get('/?search=oldest');
  const html = await sent.text();
  expect(html).not.toContain('activities found');
  expect(html).not.toContain('No matching activities');

  await page.goto('/?search=oldest');
  await expect(main.getByText('Loading...')).toBeVisible();
  await expect(found).toBeHidden();
  await expect(none).toBeHidden();
  answer.resolve();
  await expect(found).toHaveText('1 activity found');
  await expect(cards).toHaveCount(1);

  await page.unroute(isSearch);
  await page.route(isSearch, (route) => route.fulfill({ status: 503, json: { message: 'unavailable' } }));
  await page.getByRole('textbox', { name: 'Search activities' }).fill('daily');
  await expect(main.getByText('Something went wrong. Please try again.')).toBeVisible();
  await expect(cards).toHaveCount(0);
  await expect(found).toBeHidden();
  await expect(none).toBeHidden();

  await page.unroute(isSearch);
  await main.getByRole('button', { name: 'Try again' }).click();
  await expect(found).toHaveText('23 activities found');
  await expect(main.getByText('Something went wrong. Please try again.')).toBeHidden();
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

const isFeed = (url: URL) => url.pathname === '/api/v1/feed';
const isSearch = (url: URL) => isFeed(url) && url.searchParams.has('search');

test('goes back to the feed without waiting, and then brings it up to date @smoke', async ({ page }) => {
  await createRuns(page, 24);
  // No live events, which would bring the feed up to date by themselves.
  await page.routeWebSocket(/\/events/, () => {});
  await page.goto('/');
  const cards = page.locator('.activity-card');
  await expect(cards).toHaveCount(20);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(cards).toHaveCount(24);
  await page.getByRole('link', { name: 'Daily run 22' }).click();
  await expect(page).toHaveURL(/\/activities\//);

  // While the feed is off the screen, one activity is deleted elsewhere and one is new.
  const { activities } = await listActivities(page);
  const gone = activities.find(({ name }) => name === 'Daily run 3')!;
  const deleted = await page.request.delete(`/api/v1/activities/${gone.id}`, { headers });
  expect(deleted.ok()).toBe(true);
  await createRun(page, 'Fresh run', Date.now());

  const release = Promise.withResolvers<void>();
  await page.route(isFeed, async (route) => {
    await release.promise;
    await route.continue();
  });
  const feeds = requests(page, isFeed);
  const loads = requests(page, (url) => url.pathname.endsWith('__data.json'));
  await page.goBack();
  // As it was, with the page that scrolling had loaded and where it was scrolled to.
  await expect(cards).toHaveCount(24);
  await expect(page.getByText('Daily run 22')).toBeInViewport();
  await expect(cards.filter({ hasText: 'Fresh run' })).toHaveCount(0);

  release.resolve();
  await expect(cards.first()).toContainText('Fresh run');
  await expect(cards.filter({ hasText: 'Daily run 3' })).toHaveCount(0);
  await expect(cards).toHaveCount(24);
  // Longer than the pause between two refreshes, which must not start each other.
  await page.waitForTimeout(4000);
  expect(feeds).toEqual(['/api/v1/feed?limit=20']);
  expect(loads).toEqual([]);
});

test('does not show an activity again that was just deleted', async ({ page }) => {
  await createRuns(page, 3);
  await openFeed(page);
  await page.getByRole('link', { name: 'Daily run 2' }).click();
  await expect(page).toHaveURL(/\/activities\//);
  const drawn = await drawnCards(page);

  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Edit activity metadata' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(page.locator('.activity-card')).toHaveCount(2);
  await page.waitForTimeout(500);
  expect(drawn.length).toBeGreaterThan(0);
  expect(drawn.filter((text) => text.includes('Daily run 2'))).toEqual([]);
});

test('goes back to the feed without a connection, and catches up when it returns @smoke', async ({ page, context }) => {
  await createRuns(page, 3);
  // Firefox keeps an open socket when Playwright takes it offline.
  let offline = false;
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/events/, async (socket) => {
    if (offline) {
      await socket.close();
      return;
    }
    socket.connectToServer();
    sockets.push(socket);
  });
  await openFeed(page);
  const cards = page.locator('.activity-card');
  await page.getByRole('link', { name: 'Daily run 2' }).click();
  await expect(page).toHaveURL(/\/activities\//);
  await createRun(page, 'Fresh run', Date.now());

  offline = true;
  await context.setOffline(true);
  await Promise.all(sockets.map((socket) => socket.close()));
  await page.goBack();
  await expect(cards).toHaveCount(3);
  await expect(page.getByText('Server unavailable')).toBeVisible();
  await expect(cards).toHaveCount(3);

  offline = false;
  await context.setOffline(false);
  await expect(cards.first()).toContainText('Fresh run');
  await expect(cards).toHaveCount(4);
  await expect(page.getByText('Server unavailable')).toHaveCount(0);
});

test('shows what arrived while the open feed had lost its events', async ({ page }) => {
  await createRuns(page, 3);
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/events/, (socket) => {
    socket.connectToServer();
    sockets.push(socket);
  });
  await openFeed(page);
  const cards = page.locator('.activity-card');
  await expect(cards).toHaveCount(3);
  await expect.poll(() => sockets.length).toBe(1);

  // The page asks for a ticket each time it connects, and fails to get one while the server is away.
  const tickets = '**/api/v1/auth/activity-events-ticket*';
  await page.route(tickets, (route) => route.abort());
  await sockets[0]!.close();
  await createRun(page, 'Fresh run', Date.now());
  const feeds = requests(page, isFeed);
  await page.unroute(tickets);
  await expect(cards.first()).toContainText('Fresh run');
  await expect(cards).toHaveCount(4);
  expect(feeds).toEqual(['/api/v1/feed?limit=20']);
});

test('says so when the feed from before cannot be brought up to date', async ({ page }) => {
  await createRuns(page, 3);
  await openFeed(page);
  const cards = page.locator('.activity-card');
  await page.getByRole('link', { name: 'Daily run 2' }).click();
  await expect(page).toHaveURL(/\/activities\//);

  await page.route(isFeed, (route) =>
    route.fulfill({ status: 503, json: { message: 'Unavailable', statusCode: 503 } }),
  );
  await page.goBack();
  await expect(page.getByText('Server unavailable')).toBeVisible();
  await expect(cards).toHaveCount(3);

  await page.unroute(isFeed);
  await expect(async () => {
    // The socket may still be connecting when the page asks for its first events.
    await createRun(page, 'Fresh run', Date.now());
    await expect(page.getByText('Server unavailable')).toHaveCount(0, { timeout: 5000 });
  }).toPass();
  await expect(cards.first()).toContainText('Fresh run');
});

/**
Lets the page draw only the first cards when it goes back to the feed. The rest follow once this is released.
*/
async function holdCards(page: Page) {
  await page.evaluate(() => {
    const later = setTimeout;
    const held: (() => void)[] = [];
    Object.assign(globalThis, {
      // The feed adds cards right after a frame, so without a delay.
      setTimeout: (run: () => void, delay?: number, ...rest: unknown[]) => {
        if (delay !== undefined) {
          return later(run, delay, ...rest);
        }
        held.push(run);
        return 0;
      },
      releaseCards: () => {
        Object.assign(globalThis, { setTimeout: later });
        for (const run of held) {
          run();
        }
      },
    });
  });
  return () => page.evaluate(() => (globalThis as unknown as { releaseCards: () => void }).releaseCards());
}

const card = (page: Page, name: string) =>
  page.locator('.activity-card').filter({ has: page.getByRole('heading', { name, exact: true }) });

const cardTop = (page: Page, name: string) =>
  card(page, name).evaluate((element) => Math.round(element.getBoundingClientRect().top));

async function openFrom(page: Page, name: string) {
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
  await card(page, name).evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(200);
  const top = await cardTop(page, name);
  await card(page, name).locator('a[href^="/activities/"]').first().click();
  await expect(page).toHaveURL(/\/activities\//);
  return top;
}

test('draws the cards in view first when going back, in the same place, and then the others @smoke', async ({
  page,
}) => {
  await createRuns(page, 45);
  await page.goto('/');
  const cards = page.locator('.activity-card');
  await expect(cards).toHaveCount(20);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(cards).toHaveCount(40);
  const older = requests(page, (url) => isFeed(url) && url.searchParams.has('cursor'));

  for (const number of [1, 3, 15, 20, 30]) {
    const top = await openFrom(page, `Daily run ${number}`);
    const release = await holdCards(page);
    await page.goBack();
    await expect.poll(() => cardTop(page, `Daily run ${number}`)).toBe(top);
    await page.waitForTimeout(200);
    expect(await cards.count()).toBeLessThan(40);
    expect(await cardTop(page, `Daily run ${number}`)).toBe(top);

    await release();
    await expect(cards).toHaveCount(40);
    expect(await cardTop(page, `Daily run ${number}`)).toBe(top);
  }
  // The end of the drawn cards is not the end of the feed.
  expect(older).toEqual([]);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(cards).toHaveCount(45);
  expect(older).toHaveLength(1);
});

test('does not ask for older activities before the feed is drawn', async ({ page }) => {
  await createRuns(page);
  await page.goto('/');
  const cards = page.locator('.activity-card');
  await openFrom(page, 'Daily run 1');
  const older = requests(page, (url) => isFeed(url) && url.searchParams.has('cursor'));
  const release = await holdCards(page);
  await page.locator('aside a[href="/"]').first().click();
  await expect(card(page, 'Daily run 1')).toBeInViewport();
  await page.waitForTimeout(500);
  expect(await cards.count()).toBeLessThan(20);
  expect(older).toEqual([]);

  await release();
  await expect(cards).toHaveCount(20);
  expect(older).toEqual([]);
});

test('keeps the card in view when activities arrive before the feed is drawn', async ({ page }) => {
  await createRuns(page);
  // No live events, which would bring the feed up to date by themselves.
  await page.routeWebSocket(/\/events/, () => {});
  await page.goto('/');
  const cards = page.locator('.activity-card');
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(cards).toHaveCount(24);
  await openFrom(page, 'Daily run 12');
  await Promise.all(
    Array.from({ length: 10 }, (_, index) => createRun(page, `Fresh run ${index}`, Date.now() + index)),
  );

  const release = await holdCards(page);
  await page.goBack();
  await expect(cards.filter({ hasText: 'Fresh run' })).toHaveCount(10);
  await expect(card(page, 'Daily run 12')).toHaveCount(1);
  await release();
  await expect(cards).toHaveCount(34);
});

test('draws the whole feed in a hidden tab', async ({ page }) => {
  await createRuns(page);
  await page.goto('/');
  const cards = page.locator('.activity-card');
  await expect(cards).toHaveCount(20);
  await openFrom(page, 'Daily run 1');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true });
    Object.assign(globalThis, { requestAnimationFrame: () => 0 });
  });
  await page.goBack();
  await expect(cards).toHaveCount(20);
});

test('keeps the place in the feed when leaving it before it has scrolled there', async ({ page }) => {
  await createRuns(page);
  await page.goto('/');
  await expect(page.locator('.activity-card')).toHaveCount(20);
  const top = await openFrom(page, 'Daily run 15');
  await page.evaluate(() => {
    const frame = requestAnimationFrame;
    Object.assign(globalThis, {
      requestAnimationFrame: () => 0,
      giveFrames: () => Object.assign(globalThis, { requestAnimationFrame: frame }),
    });
  });
  await page.goBack();
  await expect(card(page, 'Daily run 15')).toHaveCount(1);
  await page.goForward();
  await expect(page.locator('.activity-card')).toHaveCount(0);

  await page.evaluate(() => (globalThis as unknown as { giveFrames: () => void }).giveFrames());
  await page.goBack();
  await expect.poll(() => cardTop(page, 'Daily run 15')).toBe(top);
  await expect(page.locator('.activity-card')).toHaveCount(20);
});

const place = (page: Page) => page.evaluate(() => Math.round(scrollY));

/**
Scrolls the feed to its end until it has this many cards. Resolves to where that is.
*/
async function scrollFeed(page: Page, count: number) {
  const cards = page.locator('.activity-card');
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
  await expect(cards).not.toHaveCount(0);
  await expect(async () => {
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await expect(cards).toHaveCount(count, { timeout: 1000 });
  }).toPass();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight - 2 * innerHeight));
  await page.waitForTimeout(200);
  return place(page);
}

const follow = async (page: Page, path: string) => {
  await page.locator(`aside a[href="${path}"]`).first().click();
  await expect(page).toHaveURL(path);
};

test('goes back to the same place after many visits to the feed and a reload @smoke', async ({ page }) => {
  await createRuns(page, 45);
  await page.goto('/people');
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
  // As in a tab that has been open for long: there is room for the feed twice, not once for every visit.
  await page.evaluate(() => {
    let filler = '';
    for (let size = 4 * 1024 * 1024; size >= 1024; size /= 2) {
      try {
        sessionStorage.setItem('filler', filler + '.'.repeat(size));
        filler += '.'.repeat(size);
      } catch {
        // Full. Half of that may fit.
      }
    }
    sessionStorage.setItem('filler', filler.slice(100 * 1024));
  });

  let left = 0;
  for (let visit = 0; visit < 6; visit++) {
    await follow(page, '/');
    left = await scrollFeed(page, visit % 2 ? 40 : 45);
    await follow(page, '/people');
  }
  await page.reload();
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
  await page.goBack();
  await expect.poll(() => place(page)).toBe(left);
  await expect(page.locator('.activity-card')).toHaveCount(40);
});

test('goes back through several visits to the feed, each as far down as it was @smoke', async ({ page }) => {
  await createRuns(page, 45);
  // No live events, which would bring the feed up to date by themselves.
  await page.routeWebSocket(/\/events/, () => {});
  const cards = page.locator('.activity-card');
  await page.goto('/');
  await scrollFeed(page, 45);
  await openFrom(page, 'Daily run 42');
  await follow(page, '/');
  const middle = await scrollFeed(page, 40);
  await follow(page, '/people');
  await follow(page, '/');
  await expect(cards).toHaveCount(20);
  await follow(page, '/people');

  const expectVisits = async () => {
    await page.goBack();
    await expect(cards).toHaveCount(20);
    await page.goBack();
    await expect(page).toHaveURL('/people');
    await page.goBack();
    await expect(cards).toHaveCount(40);
    await expect.poll(() => place(page)).toBe(middle);
    await page.goBack();
    await expect(page).toHaveURL(/\/activities\//);
    await page.goBack();
    await expect(cards).toHaveCount(45);
    await expect(card(page, 'Daily run 42')).toBeInViewport();
    await page.goForward();
    await expect(page).toHaveURL(/\/activities\//);
    await page.goForward();
    await expect(cards).toHaveCount(40);
    await expect.poll(() => place(page)).toBe(middle);
    await page.evaluate(() => history.go(3));
    await expect(page).toHaveURL('/people');
  };
  await expectVisits();
  await page.reload();
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
  await expectVisits();

  // Straight to the first visit, which the others did not go as far down as. Something is new meanwhile.
  await page.reload();
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
  await createRun(page, 'Fresh run', Date.now());
  await page.evaluate(() => history.go(-5));
  await expect(cards).toHaveCount(46);
  await expect(cards.first()).toContainText('Fresh run');
  await expect(cards.last()).toContainText('Oldest run 45');
  // The whole feed is there, so nothing is loaded twice.
  await page.waitForTimeout(500);
  await expect(cards).toHaveCount(46);
});

test('goes back to the same place when the browser stores nothing', async ({ page }) => {
  await createRuns(page, 45);
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, 'sessionStorage', {
      get: () => {
        throw new DOMException('Forbidden', 'SecurityError');
      },
    });
  });
  await page.goto('/');
  const left = await scrollFeed(page, 40);
  await follow(page, '/people');
  await page.goBack();
  await expect.poll(() => place(page)).toBe(left);
  await expect(page.locator('.activity-card')).toHaveCount(40);
});

test('sends the whole first page of the feed from the server', async ({ page: owner, authState, browser }) => {
  await createRuns(owner);
  const context = await browser.newContext({
    baseURL: 'http://127.0.0.1:2396',
    storageState: authState,
    javaScriptEnabled: false,
  });
  try {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.locator('.activity-card')).toHaveCount(20);
  } finally {
    await context.close();
  }
});

test('goes to the feed from another page without dropping it from the history', async ({ context, page }) => {
  await page.goto('/people?from=test');
  const home = page.getByRole('link', { name: 'Home', exact: true });

  // The browser asks for the feed in a tab of its own. Playwright does not always report that tab, or its address: it
  // can miss the answer while it is still attaching to the tab. It does report every request.
  const opened = context.waitForEvent('request', (request) => request.isNavigationRequest());
  await home.click({ modifiers: ['ControlOrMeta'] });
  const request = await opened;
  expect(new URL(request.url()).pathname).toBe('/');
  await expect(page).toHaveURL('/people?from=test');

  await page.getByRole('button', { name: 'Search activities' }).click();
  await page.getByRole('textbox', { name: 'Search activities' }).fill('hill');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.getByRole('textbox', { name: 'Search activities' })).toBeFocused();
  await expect(page).toHaveURL('/people?from=test');

  await home.click();
  await expect(page).toHaveURL('/');
  await page.goBack();
  await expect(page).toHaveURL('/people?from=test');
});
