import type { Page } from '@playwright/test';
import { expect, test } from '../../browser/fixtures';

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

// No test here needs live events, and a session gets few event tickets a minute, which the tests after these use.
test.beforeEach(({ page }) =>
  page.route('**/api/v1/auth/activity-events-ticket', (route) => route.fulfill({ status: 503 })),
);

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
