import type { Page, WebSocketRoute } from '@playwright/test';
import { expect, test } from '../../browser/fixtures';

const headers = { origin: 'http://127.0.0.1:2396' };

/**
A run of a kilometre along a meridian of its own. The same day gives the same route.
*/
function gpx(hour: number) {
  const points = Array.from({ length: 61 }, (_, index) => {
    const time = new Date(Date.UTC(2030, 2, 1, hour, 0, index * 5)).toISOString();
    return `<trkpt lat="${(20 + index * 0.00015).toFixed(6)}" lon="-150"><ele>10</ele><time>${time}</time></trkpt>`;
  });
  return Buffer.from(
    `<?xml version="1.0"?><gpx version="1.1" creator="Kondis synthetic test" xmlns="http://www.topografix.com/GPX/1/1"><trk><type>run</type><trkseg>${points.join('')}</trkseg></trk></gpx>`,
  );
}

/**
Uploads a run and resolves to its id once it is stored.
*/
async function uploadRun(page: Page, hour: number) {
  const response = await page.request.post('/api/v1/upload/activity', {
    headers,
    multipart: { file: { name: `matched-${hour}.gpx`, mimeType: 'application/gpx+xml', buffer: gpx(hour) } },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { uploadId } = (await response.json()) as { uploadId: string };
  let id: string | null | undefined;
  await expect
    .poll(async () => {
      const upload = await page.request.get(`/api/v1/uploads/${uploadId}`);
      ({ activityId: id } = (await upload.json()) as { activityId?: string | null });
      return id;
    })
    .toBeTruthy();
  return id!;
}

const matchedOnServer = async (page: Page, id: string) => {
  const response = await page.request.get(`/api/v1/activities/${id}`);
  return ((await response.json()) as { matchedRouteCount: number | null }).matchedRouteCount;
};

/**
Opens the second of two runs on the same route as it is right after its upload, before the server has matched it.
Time stands still there until the test moves it. `matched` says whether the server has the matches by now, and `asked`
counts how often the page asked for them.
*/
async function openUnmatched(page: Page) {
  await uploadRun(page, 8);
  const id = await uploadRun(page, 9);
  await expect.poll(() => matchedOnServer(page, id)).toBe(2);

  const server = { matched: false, asked: 0 };
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/events/, (route) => {
    socket = route;
  });
  await page.route(`**/activities/${id}/__data.json*`, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    expect(body).toContain(String.raw`\"matchedRouteCount\":2`);
    await route.fulfill({
      response,
      body: body.replace(String.raw`\"matchedRouteCount\":2`, String.raw`\"matchedRouteCount\":null`),
    });
  });
  const isActivity = (url: URL) => url.pathname === `/api/v1/activities/${id}`;
  await page.route(isActivity, async (route) => {
    if (route.request().method() !== 'GET') {
      return route.continue();
    }
    server.asked++;
    const response = await route.fetch();
    const body = await response.text();
    // The page has the graphs, by far the largest part, and asks for the rest only.
    expect.soft(JSON.parse(body).analysis).toBeNull();
    await route.fulfill({
      response,
      body: server.matched ? body : body.replace('"matchedRouteCount":2', '"matchedRouteCount":null'),
    });
  });

  await page.goto('/');
  await expect.poll(() => socket).toBeTruthy();
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  await page.locator(`.activity-card a[href="/activities/${id}"]`).first().click();
  await expect(page.getByRole('table', { name: 'Activity kilometre splits' })).toBeVisible();
  const card = page.getByRole('heading', { name: /^2 activities on this route$/i });
  await expect(card).toHaveCount(0);
  const announce = () => socket!.send(JSON.stringify({ type: 'activity.updated', activity: { id } }));
  return { id, server, card, announce };
}

test('shows the matched routes of an open activity when the server has found them', async ({ page }) => {
  const { server, card, announce } = await openUnmatched(page);
  await page.getByRole('button', { name: 'Edit activity metadata' }).click();
  const name = page.getByPlaceholder('Activity name');
  await name.fill('Half a new name');

  // The best efforts are ranked first, which the server tells in the same way.
  announce();
  await expect.poll(() => server.asked).toBe(1);
  await expect(card).toHaveCount(0);
  server.matched = true;
  announce();

  await expect(card).toBeVisible();
  await expect(name).toHaveValue('Half a new name');
  await expect(name).toBeFocused();
  // It knows them now, and does not ask again.
  announce();
  await page.clock.runFor(60_000);
  expect(server.asked).toBe(2);
});

test('shows the matched routes of an open activity when the event about them was missed', async ({ page }) => {
  const { server, card } = await openUnmatched(page);
  server.matched = true;
  await page.clock.runFor(2000);
  await expect(card).toBeVisible();
  await page.clock.runFor(60_000);
  expect(server.asked).toBe(1);
});

test('stops asking for matched routes that never come', async ({ page }) => {
  const { server, card } = await openUnmatched(page);
  for (const [seconds, asked] of [
    [2, 1],
    [8, 2],
    [600, 2],
  ]) {
    await page.clock.runFor(seconds * 1000);
    await expect.poll(() => server.asked).toBe(asked);
  }
  await expect(card).toHaveCount(0);
});
