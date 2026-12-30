import type { Page, Route } from '@playwright/test';
import { activityCount, expect, test } from '../../browser/fixtures';

const headers = { origin: 'http://127.0.0.1:2396' };

/**
A short GPX recording. The track name is there to show that an uploaded file does not name its activity.
*/
function gpx(name: string, sport: string, day: number) {
  const points = Array.from({ length: 12 }, (_, index) => {
    const time = new Date(Date.UTC(2030, 0, day, 10, index)).toISOString();
    return `<trkpt lat="0" lon="${-140 + index * 0.0001}"><ele>10</ele><time>${time}</time></trkpt>`;
  });
  return {
    name,
    mimeType: 'application/gpx+xml',
    buffer: Buffer.from(
      `<?xml version="1.0"?><gpx version="1.1" creator="Kondis synthetic test" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Embedded name</name><type>${sport}</type><trkseg>${points.join('')}</trkseg></trk></gpx>`,
    ),
  };
}
const files = [gpx('first.gpx', 'run', 1), gpx('second.gpx', 'ride', 2)];

/**
Opens the upload page and collects the activities it downloads.
*/
async function openUpload(page: Page) {
  const downloads: string[] = [];
  let notificationLoads = 0;
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === 'GET' && /^\/api\/v1\/activities\/[\da-f-]{36}$/.test(pathname)) {
      downloads.push(pathname);
    }
    if (pathname === '/api/v1/notifications') {
      notificationLoads++;
    }
  });
  await page.goto('/upload');
  // The page loads its notifications when its scripts run, and again when its events connection is open. A file chosen
  // before the first is lost, and one chosen before the second may never get its link.
  await expect.poll(() => notificationLoads).toBeGreaterThanOrEqual(2);
  return downloads;
}

const rowOf = (page: Page, file: string) => page.locator('main .divide-y > div').filter({ hasText: file });

async function uploadBoth(page: Page) {
  await page.locator('input[type=file]').setInputFiles(files);
  await expect(page.getByText('2 activities uploaded.')).toBeVisible();
  await expect(page.locator('main .divide-y a')).toHaveCount(2);
}

test('links uploaded files to their activities without downloading them', async ({ page }) => {
  const downloads = await openUpload(page);
  await uploadBoth(page);
  await page.waitForTimeout(1000);
  expect(downloads).toEqual([]);

  const links: [sport: string, href: string][] = [];
  for (const [file, sport] of [
    ['first.gpx', 'Run'],
    ['second.gpx', 'Ride'],
  ]) {
    const row = rowOf(page, file);
    await expect(row).toContainText('Done');
    const href = await row.getByRole('link', { name: sport, exact: true }).getAttribute('href');
    links.push([sport, href!]);
  }
  for (const [sport, href] of links) {
    await page.goto(href);
    await expect(page.getByRole('heading', { name: sport, exact: true, level: 1 })).toBeVisible();
  }
});

test('says which file could not be read', async ({ page }) => {
  await openUpload(page);
  const corrupt = (text: string) => ({ ...files[1], name: 'corrupt.gpx', buffer: Buffer.from(`<gpx>${text}`) });
  const input = page.locator('input[type=file]');
  await input.setInputFiles([files[0], corrupt('one')]);
  await expect(page.getByText('1 uploaded; 1 failed.')).toBeVisible();
  await expect(rowOf(page, 'first.gpx')).toContainText('Done');
  await expect(rowOf(page, 'corrupt.gpx')).toContainText('This file could not be processed.');

  await input.setInputFiles([corrupt('another')]);
  await expect(page.getByText('0 uploaded; 1 failed.')).toBeVisible();
  await expect(page.getByText('Activity uploaded.')).toBeHidden();
});

test('opens the activity of a single file, also when its event is lost', async ({ page }) => {
  await page.routeWebSocket(/\/events/, () => {});
  await openUpload(page);
  await page.locator('input[type=file]').setInputFiles([files[0]]);
  await expect(page).toHaveURL(/\/activities\/[\da-f-]{36}$/);
});

test('shows the name of a renamed activity when its file is uploaded again', async ({ page }) => {
  const downloads = await openUpload(page);
  await uploadBoth(page);
  const href = await rowOf(page, 'first.gpx').getByRole('link').getAttribute('href');
  const renamed = await page.request.put(`/api/v1${href}`, { headers, data: { name: 'Renamed run' } });
  expect(renamed.ok(), await renamed.text()).toBe(true);

  await uploadBoth(page);
  const link = rowOf(page, 'first.gpx').getByRole('link', { name: 'Renamed run', exact: true });
  await expect(link).toHaveAttribute('href', href!);
  await expect(rowOf(page, 'second.gpx').getByRole('link', { name: 'Ride', exact: true })).toBeVisible();
  await page.waitForTimeout(1000);
  expect(downloads).toEqual([]);
});

test('sends four files at a time, also after leaving the page and choosing more @smoke', async ({ page }) => {
  // The answers wait here, so every upload is under way until the test ends it. Nothing reaches the server.
  const sent: Route[] = [];
  await page.route('**/api/v1/upload/activity', (route) => void sent.push(route));
  const uploadId = '00000000-0000-4000-8000-000000000000';
  const answer = (route: Route) => route.fulfill({ status: 201, json: { uploadId, byteSize: 1, queued: true } });
  // eslint-disable-next-line unicorn/no-null -- The API answers with JSON null, not undefined.
  await page.route('**/api/v1/uploads/*', (route) => route.fulfill({ json: { status: 'parsed', activityId: null } }));
  const choose = (prefix: string, count: number) =>
    page
      .locator('input[type=file]')
      .setInputFiles(Array.from({ length: count }, (_, index) => gpx(`${prefix}${index}.gpx`, 'run', index + 1)));

  await openUpload(page);
  await choose('early', 6);
  await expect.poll(() => sent.length).toBe(4);
  await expect(page.getByText('Uploading activity...')).toHaveCount(4);
  await expect(page.getByText('Queued', { exact: true })).toHaveCount(2);

  await page.locator('aside a[href="/"]').first().click();
  await expect(page).toHaveURL('/');
  await answer(sent[0]);
  await expect.poll(() => sent.length).toBe(5);

  await page.getByRole('button', { name: 'Add activity' }).click();
  await page.getByRole('menuitem', { name: 'Upload activity' }).click();
  await expect(page).toHaveURL('/upload');
  await choose('late', 3);
  await expect(page.getByText('Queued', { exact: true })).toHaveCount(3);
  await page.waitForTimeout(500);
  expect(sent).toHaveLength(5);

  await sent[1].abort();
  for (let index = 2; index < 9; index++) {
    await expect.poll(() => sent.length).toBeGreaterThan(index);
    await answer(sent[index]);
  }
  await expect(page.getByText('3 activities uploaded.')).toBeVisible();
  expect(sent).toHaveLength(9);
});

test('counts each file of a batch once, also one that is there twice or cannot be read @smoke', async ({ page }) => {
  await openUpload(page);
  const twice = gpx('twice.gpx', 'run', 3);
  // The server tries a file that it cannot read once more after a while, so each run has one of its own.
  const corrupt = { ...twice, name: 'corrupt.gpx', buffer: Buffer.from(`<gpx>${crypto.randomUUID()}`) };
  await page
    .locator('input[type=file]')
    .setInputFiles([files[0], twice, corrupt, twice, files[1], gpx('last.gpx', 'walk', 4)]);
  await expect(page.getByText('5 uploaded; 1 failed.')).toBeVisible();

  const rows = page.locator('main .divide-y > div');
  await expect(rows).toHaveText([/first/, /twice/, /corrupt/, /twice/, /second/, /last/]);
  const state = (index: number) => rows.nth(index).locator(':scope > span').last().innerText();
  expect(await Promise.all([0, 2, 4, 5].map((index) => state(index)))).toEqual([
    'Done',
    'This file could not be processed.',
    'Done',
    'Done',
  ]);
  // The server can read both at the same time, and then says the same about each. There is one activity for the two.
  for (const index of [1, 3]) {
    expect(['Done', 'Skipped']).toContain(await state(index));
  }
  expect(await activityCount(page)).toBe(4);
});

test('sends nothing when a zip archive is among the files', async ({ page }) => {
  let uploads = 0;
  page.on('request', (request) => {
    uploads += Number(request.url().endsWith('/upload/activity'));
  });
  await openUpload(page);
  await page.locator('input[type=file]').setInputFiles([files[0], { ...files[1], name: 'export.zip' }]);
  await expect(page.getByText('Choose one or more .fit, .tcx, or .gpx activity files.')).toBeVisible();
  await page.waitForTimeout(500);
  expect(uploads).toBe(0);
});
