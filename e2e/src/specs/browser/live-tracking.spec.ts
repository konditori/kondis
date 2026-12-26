import type { LiveActivityDtoOutput } from '@kondis/sdk';
import type { Page, WebSocketRoute } from '@playwright/test';
import { drawnCards, expect, test } from '../../browser/fixtures';

const headers = { origin: 'http://127.0.0.1:2396' };

test('adds new points to the route of a shared recording', async ({ browser, page }) => {
  const api = page.request;
  const created = await api.post('/api/v1/live-activities', {
    headers,
    data: { clientSessionId: crypto.randomUUID(), sport: 'run', startedAt: new Date().toISOString() },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as LiveActivityDtoOutput;
  const append = async (from: number, to: number) => {
    const response = await api.post(`/api/v1/live-activities/${id}/points`, {
      headers,
      data: {
        elapsedSeconds: to,
        distanceMeters: to * 10,
        points: Array.from({ length: to - from + 1 }, (_, index) => ({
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
  await append(1, 2);
  const share = await api.post(`/api/v1/live-activities/${id}/share`, { headers });
  const { token } = (await share.json()) as { token: string };

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const viewer = await context.newPage();
    // Counts the route points that Svelte makes deeply reactive. A long recording has tens of thousands.
    await viewer.addInitScript(() => {
      let proxiedPoints = 0;
      const countingProxy = new Proxy(Proxy, {
        construct(target, [value, handler]: [object, ProxyHandler<object>]) {
          if (Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === 'number')) {
            proxiedPoints++;
          }
          return new target(value, handler);
        },
      });
      Object.defineProperties(globalThis, {
        Proxy: { value: countingProxy },
        proxiedPoints: { get: () => proxiedPoints },
      });
    });
    // A clock that is an hour slow changes nothing: the page counts from the server's times.
    await viewer.clock.install({ time: Date.now() - 3_600_000 });
    await viewer.route('https://tile.openstreetmap.org/**', (route) => route.abort());
    await viewer.goto(`http://127.0.0.1:2396/live/${token}`);
    const points = viewer.locator('article', { hasText: 'GPS points' }).locator('strong');
    await expect(points).toHaveText('2');

    // The page asks for new points just after the phone, which sends every ten seconds, should have sent them.
    const poll = async (after: number) => {
      const response = viewer.waitForResponse((answer) => answer.url().endsWith(`/shared/${token}?after=${after}`));
      await viewer.clock.fastForward(12_500);
      return response;
    };
    await append(3, 7);
    const polled = await poll(2);
    expect(((await polled.json()) as LiveActivityDtoOutput).route).toHaveLength(5);
    await expect(points).toHaveText('7');

    await append(8, 8);
    await poll(7);
    await expect(points).toHaveText('8');
    expect(await viewer.evaluate('proxiedPoints')).toBe(0);

    await setState(page, id, 'ended');
    await poll(8);
    await expect(viewer.getByRole('heading', { name: 'Run finished' })).toBeVisible();
    // Nothing more comes, so the page asks once a minute from now on.
    let polls = 0;
    viewer.on('request', (request) => {
      polls += Number(request.url().includes('?after='));
    });
    await viewer.clock.runFor(55_000);
    expect(polls).toBe(0);
    await viewer.clock.runFor(10_000);
    await expect.poll(() => polls).toBe(1);
  } finally {
    await context.close();
    await api.delete(`/api/v1/live-activities/${id}`, { headers });
  }
});

const startRecording = async (page: Page) => {
  const created = await page.request.post('/api/v1/live-activities', {
    headers,
    data: { clientSessionId: crypto.randomUUID(), sport: 'run', startedAt: new Date().toISOString() },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as LiveActivityDtoOutput;
  return id;
};

const discardRecording = async (page: Page, id: string) => {
  const response = await page.request.delete(`/api/v1/live-activities/${id}`, { headers });
  expect(response.status()).toBe(204);
};

const addPoints = async (page: Page, id: string, from: number, to: number) => {
  const response = await page.request.post(`/api/v1/live-activities/${id}/points`, {
    headers,
    data: {
      elapsedSeconds: to,
      distanceMeters: to * 10,
      points: Array.from({ length: to - from + 1 }, (_, index) => ({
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

const setState = async (page: Page, id: string, status: 'paused' | 'ended') => {
  const response = await page.request.patch(`/api/v1/live-activities/${id}`, {
    headers,
    data: { status, elapsedSeconds: 10, distanceMeters: 100 },
  });
  expect(response.status()).toBe(200);
};

// Without the question every ten seconds, only an event can change the page.
const stopPolling = (page: Page) =>
  page.addInitScript(() => {
    const { setInterval } = globalThis;
    Object.defineProperty(globalThis, 'setInterval', {
      value: (handler: () => void, delay?: number) => (delay === 10_000 ? 0 : setInterval(handler, delay)),
    });
  });

const gpsPoints = (page: Page) => page.locator('article', { hasText: 'GPS points' }).locator('strong');

test('shows points, a pause and the end at once in every tab of the athlete', async ({ context, page }) => {
  const id = await startRecording(page);
  try {
    await addPoints(page, id, 1, 2);
    const tabs = [page, await context.newPage()];
    for (const tab of tabs) {
      await stopPolling(tab);
      const connected = tab.waitForEvent('websocket');
      await tab.goto(`/activities/${id}`);
      await connected;
      await expect(gpsPoints(tab)).toHaveText('2');
    }

    await addPoints(page, id, 3, 7);
    for (const tab of tabs) {
      await expect(gpsPoints(tab)).toHaveText('7');
    }
    await setState(page, id, 'paused');
    for (const tab of tabs) {
      await expect(tab.getByText('Paused', { exact: true })).toBeVisible();
    }
    await setState(page, id, 'ended');
    for (const tab of tabs) {
      await expect(tab.getByRole('heading', { name: 'Run finished' })).toBeVisible();
      await expect(gpsPoints(tab)).toHaveText('7');
    }
  } finally {
    await discardRecording(page, id);
  }
});

test('catches up when a lost events connection is back', async ({ page }) => {
  const id = await startRecording(page);
  try {
    await addPoints(page, id, 1, 2);
    await stopPolling(page);
    const connected = Promise.withResolvers<WebSocketRoute>();
    await page.routeWebSocket(/\/events/, (socket) => {
      socket.connectToServer();
      connected.resolve(socket);
    });
    await page.goto(`/activities/${id}`);
    const socket = await connected.promise;
    await expect(gpsPoints(page)).toHaveText('2');

    const tickets = '**/auth/activity-events-ticket';
    await page.route(tickets, (route) => route.abort());
    const refused = page.waitForEvent('requestfailed', (request) => request.url().endsWith('activity-events-ticket'));
    await socket.close();
    await refused;
    await addPoints(page, id, 3, 7);
    await setState(page, id, 'ended');
    await page.waitForTimeout(500);
    await expect(gpsPoints(page)).toHaveText('2');

    await page.unroute(tickets);
    await expect(gpsPoints(page)).toHaveText('7');
    await expect(page.getByRole('heading', { name: 'Run finished' })).toBeVisible();
  } finally {
    await discardRecording(page, id);
  }
});

test('goes home when the open recording is discarded on another device', async ({ page }) => {
  const id = await startRecording(page);
  await page.goto('/');
  await page.locator(`.activity-card a[href="/activities/${id}"]`).first().click();
  await expect(page.getByRole('heading', { name: 'Run in progress' })).toBeVisible();
  const drawn = await drawnCards(page);

  await discardRecording(page, id);
  await expect(page).toHaveURL('http://127.0.0.1:2396/');
  await page.waitForTimeout(500);
  expect(drawn).toEqual([]);
});

test('leaves a recording discarded here once, also when the answer is slow', async ({ page }) => {
  const id = await startRecording(page);
  await page.goto(`/activities/${id}`);
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
  await page.route(`**/api/v1/live-activities/${id}`, async (route) => {
    // The page asks for the recording again before it has the answer to the discard.
    const response = await route.fetch();
    await page.waitForResponse((polled) => polled.url().includes(`/live-activities/${id}?after=`));
    await page.waitForTimeout(500);
    await route.fulfill({ response });
  });
  page.on('dialog', (dialog) => dialog.accept());
  const before = await page.evaluate(() => history.length);
  const answered = page.waitForResponse((response) => response.request().method() === 'DELETE');
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await answered;
  await expect(page).toHaveURL('http://127.0.0.1:2396/');
  // Longer than a second visit to the home page would take.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
});

test('tells someone with the link that a discarded recording is gone', async ({ browser, page }) => {
  const id = await startRecording(page);
  const share = await page.request.post(`/api/v1/live-activities/${id}/share`, { headers });
  const { token } = (await share.json()) as { token: string };
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const viewer = await context.newPage();
    await viewer.goto(`http://127.0.0.1:2396/live/${token}`);
    await expect(viewer.getByRole('heading', { name: 'Run in progress' })).toBeVisible();

    await discardRecording(page, id);
    await expect(viewer.getByRole('heading', { name: 'This live tracking link is unavailable.' })).toBeVisible();
    await expect(viewer).toHaveURL(`http://127.0.0.1:2396/live/${token}`);
  } finally {
    await context.close();
  }
});
