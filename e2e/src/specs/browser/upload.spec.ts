import type { Page } from '@playwright/test';
import { expect, test } from '../../browser/fixtures';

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
