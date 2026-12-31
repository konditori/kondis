/* eslint-disable unicorn/no-null -- The API uses JSON null, not undefined. */
import type { Page, WebSocketRoute } from '@playwright/test';
import { createRun, expect, listActivities, test } from '../../browser/fixtures';

const headers = { origin: 'http://127.0.0.1:2396' };

/**
A run of 2.5 kilometres along a meridian, one point every 5 seconds.
*/
function gpx() {
  const points = Array.from({ length: 181 }, (_, index) => {
    const time = new Date(Date.UTC(2030, 0, 1, 10, 0, index * 5)).toISOString();
    const latitude = (index * 0.000125).toFixed(6);
    return `<trkpt lat="${latitude}" lon="-140"><ele>${10 + (index % 20)}</ele><time>${time}</time></trkpt>`;
  });
  return Buffer.from(
    `<?xml version="1.0"?><gpx version="1.1" creator="Kondis synthetic test" xmlns="http://www.topografix.com/GPX/1/1"><trk><type>run</type><trkseg>${points.join('')}</trkseg></trk></gpx>`,
  );
}

/**
Uploads the run and resolves to its id once it is stored.
*/
async function uploadRun(page: Page) {
  const response = await page.request.post('/api/v1/upload/activity', {
    headers,
    multipart: { file: { name: 'run.gpx', mimeType: 'application/gpx+xml', buffer: gpx() } },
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

async function expectRecording(page: Page) {
  const map = page.getByRole('region', { name: 'Activity route map' });
  await expect(map.locator('.leaflet-overlay-pane canvas')).toBeVisible();
  // A header, two whole kilometres and the rest.
  const splits = page.getByRole('table', { name: 'Activity kilometre splits' });
  await expect(splits.getByRole('row')).toHaveCount(4);
}

// A finished live recording sends its viewer to /activity/, everything else links to /activities/.
for (const path of ['/activities', '/activity']) {
  test(`shows the map and the splits of a run at ${path}`, async ({ page }) => {
    const id = await uploadRun(page);
    await page.goto(`${path}/${id}`);
    await expect(page.getByRole('heading', { name: 'Run', exact: true, level: 1 })).toBeVisible();
    await expectRecording(page);
  });
}

test('shows the map and the splits of a run opened from the feed', async ({ page }) => {
  const id = await uploadRun(page);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const loaded = page.waitForResponse((response) => response.url().includes(`/activities/${id}/__data.json`));
  await page.locator(`.activity-card a[href="/activities/${id}"]`).first().click();
  await loaded;
  await expect(page).toHaveURL(`/activities/${id}`);
  await expectRecording(page);
});

test('shows a name with a closing script tag as text', async ({ page }) => {
  const id = await uploadRun(page);
  const name = '</script><script>window.injected = true</script><!--';
  const renamed = await page.request.put(`/api/v1/activities/${id}`, { headers, data: { name } });
  expect(renamed.ok(), await renamed.text()).toBe(true);
  for (const path of ['/activities', '/activity']) {
    await page.goto(`${path}/${id}`);
    await expect(page.getByRole('heading', { name, exact: true, level: 1 })).toBeVisible();
    // The map is drawn by the page's scripts, so they still run.
    await expectRecording(page);
    expect(await page.evaluate(() => 'injected' in globalThis)).toBe(false);
  }
});

test('shows the comments of an activity', async ({ page }) => {
  const id = await uploadRun(page);
  const sent = await page.request.post(`/api/v1/activities/${id}/comments`, { headers, data: { body: 'Well run!' } });
  expect(sent.ok(), await sent.text()).toBe(true);
  await page.goto(`/activities/${id}`);
  await expect(page.getByText('Well run!')).toBeVisible();
  await expect(page.getByText('Could not load comments.')).toHaveCount(0);
});

test('keeps nothing of an activity when a notification opens another', async ({ page }) => {
  const mapped = await uploadRun(page);
  await createRun(page, 'Without a map', Date.UTC(2030, 0, 2, 10));
  const { activities } = await listActivities(page);
  const other = activities.find(({ name }) => name === 'Without a map')!.id;
  await page.route('**/api/v1/notifications?*', (route) =>
    route.fulfill({
      json: {
        unreadCount: 0,
        notifications: [
          {
            id: crypto.randomUUID(),
            type: 'activity_like',
            createdAt: new Date().toISOString(),
            readAt: new Date().toISOString(),
            activityId: other,
            activityName: 'Without a map',
            actor: { id: crypto.randomUUID(), firstName: 'Fia', lastName: 'Friend' },
          },
        ],
      },
    }),
  );
  const heading = (name: string) => page.getByRole('heading', { name, exact: true, level: 1 });
  const edit = page.getByRole('button', { name: 'Edit activity metadata', exact: true });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const nameField = page.getByPlaceholder('Activity name', { exact: true });
  const map = page.locator('.route-map');

  await page.goto(`/activities/${mapped}`);
  await edit.click();
  await nameField.fill('With a map');
  await save.click();
  await expect(heading('With a map')).toBeVisible();
  await expect(map).toBeVisible();
  await edit.click();
  await nameField.fill('Unsaved draft');

  await page.getByRole('button', { name: 'Open notifications' }).click();
  await page.getByRole('link', { name: /Fia Friend/ }).click();
  await expect(page).toHaveURL(`/activities/${other}`);
  await expect(heading('Without a map')).toBeVisible();
  await expect(nameField).toBeHidden();
  await expect(map).toBeHidden();

  await edit.click();
  await expect(nameField).toHaveValue('Without a map');
  await nameField.fill('Still without a map');
  await save.click();
  await expect(heading('Still without a map')).toBeVisible();

  await page.goBack();
  await expect(heading('With a map')).toBeVisible();
  await expectRecording(page);
});

test('shows every page of comments, and drops the error once they load', async ({ page }) => {
  await createRun(page, 'Discussed run', Date.UTC(2030, 0, 3, 10));
  const { activities } = await listActivities(page);
  const comment = (index: number) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    body: `Comment ${index}`,
    createdAt: new Date(Date.UTC(2030, 0, 3, 11, index)).toISOString(),
    updatedAt: new Date(Date.UTC(2030, 0, 3, 11, index)).toISOString(),
    user: { id: crypto.randomUUID(), firstName: 'Fia', lastName: 'Friend', avatarUrl: null },
  });
  const pages = [
    { comments: Array.from({ length: 50 }, (_, index) => comment(index + 1)), nextCursor: comment(50).id },
    { comments: [comment(51)], nextCursor: null },
  ];
  let down = true;
  await page.route(/\/comments\?/, (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    return down ? route.fulfill({ status: 503 }) : route.fulfill({ json: pages[cursor ? 1 : 0] });
  });
  // The page loads the comments again when it has missed events.
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/events/, (socket) => {
    socket.connectToServer();
    sockets.push(socket);
  });
  await page.goto(`/activities/${activities.find(({ name }) => name === 'Discussed run')!.id}`);
  const comments = page.getByRole('region', { name: 'Comments' });
  const error = comments.getByText('Could not load the comments.');
  await expect(error).toBeVisible();

  down = false;
  await expect.poll(() => sockets.length).toBeGreaterThan(0);
  await sockets.at(-1)!.close();
  await expect(comments.getByRole('article')).toHaveCount(51);
  await expect(comments.getByRole('article').last()).toContainText('Comment 51');
  await expect(error).toBeHidden();
});
