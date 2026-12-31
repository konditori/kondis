/* eslint-disable unicorn/no-null -- Missing API metrics are JSON null, not undefined. */
import type { Page, Route } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import {
  activityCount,
  expect,
  finishImport,
  getActivity,
  getStatus,
  importTakeout,
  listActivities,
  openTakeoutPage,
  startImport,
  stat,
  test,
} from '../../browser/fixtures';
import { makeTakeout, manualName, runDescription, runName } from '../../fixtures/takeout';

const ARCHIVE = '**/upload/strava/imports/*/archive*';
const readyImages = async (page: Page, id: string) => {
  const { images } = await getActivity(page, id);
  return images.filter((image) => image.status === 'ready').length;
};
type Me = { firstName: string; lastName: string; email: string; avatarUrl: string | null };
const me = async (page: Page) => {
  const response = await page.request.get('/api/v1/auth/me');
  return (await response.json()) as Me;
};
const avatarUrl = async (page: Page) => {
  const user = await me(page);
  return user.avatarUrl;
};

test('uploads a mixed takeout, imports it on the server and opens the result @smoke', async ({ page }, info) => {
  const sent: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && path.includes('/upload/strava/')) {
      sent.push(`${request.method()} ${path}`);
    }
  });
  const id = await importTakeout(page, await makeTakeout(info.outputPath('mixed.zip')));
  await finishImport(page, id);
  await expect(stat(page, 'Imported')).toHaveText('5');
  await expect(stat(page, 'Duplicates')).toHaveText('0');
  // The browser sends the archive as it is, in one chunk at this size: no per-activity requests.
  expect(sent).toEqual(['POST /api/v1/upload/strava/imports', `PUT /api/v1/upload/strava/imports/${id}/archive`]);

  const { activities, total } = await listActivities(page);
  expect(total).toBe(5);
  const run = activities.find((activity) => activity.name === runName)!;
  const manual = activities.find((activity) => activity.name === manualName)!;
  expect(run).toMatchObject({ sport: 'trail_run', description: runDescription });
  expect(run.metrics?.distance).toBeGreaterThan(0);
  expect(activities.find((activity) => activity.name === 'Synthetic commute')).toMatchObject({
    sport: 'ride',
    tags: ['commute'],
    startedAt: '2030-01-01T10:00:00.000Z',
  });
  expect(activities.find((activity) => activity.name === 'Synthetic TCX run')).toMatchObject({
    metrics: { elapsedTime: 660, calories: 50 },
  });
  expect(manual).toMatchObject({
    sport: 'walk',
    startedAt: '2030-01-03T12:00:00.000Z',
    metrics: { elapsedTime: 1800, movingTime: 1500, distance: 2500, avgHr: null, maxHr: null, calories: null },
  });
  await expect.poll(() => readyImages(page, run.id)).toBe(1);
  await expect.poll(() => readyImages(page, manual.id)).toBe(1);

  expect(await me(page)).toMatchObject({ firstName: 'Synthetic', lastName: 'Importer', email: 'browser@example.com' });
  await expect.poll(() => avatarUrl(page)).toBeTruthy();
  const avatar = await page.request.get((await avatarUrl(page))!);
  expect(avatar.ok()).toBe(true);
  expect(avatar.headers()['content-type']).toContain('image/');

  const detail = await getActivity(page, run.id);
  expect(detail.images[0]).toMatchObject({ caption: 'Synthetic, caption', width: 32, height: 24, status: 'ready' });
  for (const url of [detail.images[0].original, detail.images[0].thumbnail, detail.images[0].preview]) {
    expect(url).toBeTruthy();
    const image = await page.request.get(url!);
    expect(image.ok()).toBe(true);
    expect(image.headers()['content-type']).toContain('image/');
  }
  expect(detail.track?.coordinates.length).toBeGreaterThan(0);
  expect(detail.analysis?.route.length).toBeGreaterThan(0);
  await page.goto(`/activities/${run.id}`);
  await expect(page.getByRole('heading', { name: runName, exact: true })).toBeVisible();
  const photo = page.getByRole('img', { name: 'Synthetic, caption', exact: true });
  await expect(photo).toBeVisible();
  await expect
    .poll(() => photo.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0))
    .toBe(true);
});

test('importing the same takeout again completes with duplicates', async ({ page }, info) => {
  const path = await makeTakeout(info.outputPath('duplicates.zip'));
  const first = await importTakeout(page, path);
  await finishImport(page, first);
  await page.getByRole('button', { name: 'Import another takeout', exact: true }).click();
  const second = await startImport(page, path);
  expect(second).not.toBe(first);
  await finishImport(page, second, { total: 5, processed: 5, failed: 0, duplicates: 5 });
  await expect(stat(page, 'Duplicates')).toHaveText('5');
  expect(await activityCount(page)).toBe(5);
});

test('imports a wrapper directory and ZIP64 @smoke', async ({ page }, info) => {
  const path = await makeTakeout(info.outputPath('wrapped.zip'), { root: 'export/', zip64: true });
  await finishImport(page, await importTakeout(page, path));
  expect(await activityCount(page)).toBe(5);
});

test('keeps valid activities and reports archive and server failures', async ({ page }, info) => {
  const path = await makeTakeout(info.outputPath('partial.zip'), { variant: 'partial' });
  await finishImport(page, await importTakeout(page, path), { total: 7, processed: 7, failed: 2, duplicates: 0 });
  await expect(stat(page, 'Failed')).toHaveText('2');
  await expect(page.getByText('1 archive entries could not be extracted')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Activities that failed', exact: true })).toBeVisible();
  expect(await activityCount(page)).toBe(5);
});

for (const variant of ['corrupt', 'missing-manifest', 'ambiguous-manifest'] as const) {
  test(`rejects ${variant} and recovers with a valid archive`, async ({ page }, info) => {
    const id = await importTakeout(page, await makeTakeout(info.outputPath('invalid.zip'), { variant }));
    await expect.poll(() => getStatus(page, id), { timeout: 30_000 }).toMatchObject({ status: 'failed' });
    await expect(page.getByRole('heading', { name: 'Import failed', exact: true })).toBeVisible();
    const { error } = await getStatus(page, id);
    expect(error).toBeTruthy();
    await expect(page.getByText(error!)).toBeVisible();
    expect(await activityCount(page)).toBe(0);
    await page.getByRole('button', { name: 'Import another takeout', exact: true }).click();
    await finishImport(page, await startImport(page, await makeTakeout(info.outputPath('valid.zip'))));
  });
}

test('refuses a file that is not a .zip before sending anything', async ({ page }, info) => {
  const path = info.outputPath('activities.csv');
  await writeFile(path, 'Filename\n');
  await openTakeoutPage(page);
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') {
      requests.push(request.url());
    }
  });
  await page.getByLabel('Import from Strava', { exact: true }).setInputFiles(path);
  await expect(page.getByText('Choose the .zip file Strava emailed you.')).toBeVisible();
  expect(requests).toEqual([]);
});

test('empty manifest completes without getting stuck', async ({ page }, info) => {
  const path = await makeTakeout(info.outputPath('empty.zip'), { variant: 'empty' });
  await finishImport(page, await importTakeout(page, path), { total: 0, processed: 0, failed: 0, duplicates: 0 });
  await expect(stat(page, 'Imported')).toHaveText('0');
});

// Holds every archive chunk before it reaches the API until released, then drops it.
function gateArchive() {
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const handler = async (route: Route) => {
    reached();
    await released;
    try {
      await route.abort();
    } catch (error) {
      // Stopping the upload or leaving the page already cancelled the held request.
      if (!(error instanceof Error) || !error.message.includes('Route is already handled')) {
        throw error;
      }
    }
  };
  return { held, release, handler };
}

test('an interrupted upload resumes with the same file after a reload', async ({ page, context }, info) => {
  const path = await makeTakeout(info.outputPath('resume.zip'));
  const gate = gateArchive();
  await context.route(ARCHIVE, gate.handler);
  try {
    const id = await importTakeout(page, path);
    await gate.held;
    await expect(page.getByText('Keep this page open until the upload finishes.')).toBeVisible();
    // The page asks before it is left mid-upload; this test leaves anyway.
    page.on('dialog', (dialog) => void dialog.accept());
    await page.reload();
    gate.release();
    await context.unroute(ARCHIVE, gate.handler);

    await expect(page.getByText('The upload of resume.zip stopped at 0%.', { exact: false })).toBeVisible();
    const other = await makeTakeout(info.outputPath('other.zip'), { variant: 'empty' });
    await page.getByLabel('Import from Strava', { exact: true }).setInputFiles(other);
    await expect(page.getByText('That is not the file this upload started with. Choose resume.zip.')).toBeVisible();

    const created: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/imports')) {
        created.push(request.url());
      }
    });
    await page.getByLabel('Import from Strava', { exact: true }).setInputFiles(path);
    await finishImport(page, id);
    expect(created).toEqual([]);
    expect(await activityCount(page)).toBe(5);
  } finally {
    gate.release();
  }
});

test('stopping the upload cancels the import and allows a fresh one', async ({ page, context }, info) => {
  const path = await makeTakeout(info.outputPath('cancel.zip'));
  const gate = gateArchive();
  await context.route(ARCHIVE, gate.handler);
  try {
    const id = await importTakeout(page, path);
    await gate.held;
    await page.getByRole('button', { name: 'Stop upload', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Import stopped', exact: true })).toBeVisible();
    expect(await getStatus(page, id)).toMatchObject({ status: 'cancelled', processed: 0 });
    gate.release();
    await context.unroute(ARCHIVE, gate.handler);

    await page.getByRole('button', { name: 'Import another takeout', exact: true }).click();
    const next = await startImport(page, path);
    expect(next).not.toBe(id);
    await finishImport(page, next);
    expect(await getStatus(page, id)).toMatchObject({ status: 'cancelled' });
    expect(await activityCount(page)).toBe(5);
  } finally {
    gate.release();
  }
});

test('the import carries on after leaving the page', async ({ page }, info) => {
  const id = await importTakeout(page, await makeTakeout(info.outputPath('leave.zip')));
  await expect
    .poll(async () => {
      const { status } = await getStatus(page, id);
      return status;
    })
    .not.toBe('receiving');
  await page.goto('/');
  await expect
    .poll(() => getStatus(page, id), { timeout: 30_000 })
    .toMatchObject({ status: 'completed', processed: 5 });
  await openTakeoutPage(page);
  await expect(page.getByRole('heading', { name: 'Import finished', exact: true })).toBeVisible();
  await expect(stat(page, 'Imported')).toHaveText('5');
});

test('larger import remains responsive @scale', async ({ page }, info) => {
  test.skip(!process.env.KONDIS_E2E_SCALE, 'Slow: set KONDIS_E2E_SCALE=1 to run it');
  test.setTimeout(180_000);
  const id = await importTakeout(page, await makeTakeout(info.outputPath('large.zip'), { extraActivities: 100 }));
  const stop = page.getByRole('button', { name: /^Stop (upload|import)$/ });
  await stop.focus();
  await expect(stop).toBeFocused();
  await expect
    .poll(() => getStatus(page, id), { timeout: 150_000 })
    .toMatchObject({ status: 'completed', total: 105, processed: 105, failed: 0 });
  await expect(page.getByRole('heading', { name: 'Import finished', exact: true })).toBeVisible();
  expect(await activityCount(page)).toBe(105);
});
