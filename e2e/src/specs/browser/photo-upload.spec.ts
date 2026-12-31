import type { Page, Route } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRun, expect, getActivity, test } from '../../browser/fixtures';
import { png } from '../../fixtures/png';

// Each photo has a width of its own, which tells them apart on the server.
const pixels = (number: number) => png(number, 32 + number);
const photo = (number: number, buffer = pixels(number)) => ({ name: `${number}.png`, mimeType: 'image/png', buffer });
const photos = (count: number) => Array.from({ length: count }, (_, index) => photo(index + 1));

const isUpload = (route: Route) => route.request().method() === 'POST';
const banner = (page: Page) => page.locator('main').getByText(/Could not upload|Larger than|did not accept/);
const tryAgain = (page: Page) => page.getByRole('button', { name: 'Try again', exact: true });
const choose = (page: Page, files: Parameters<ReturnType<Page['locator']>['setInputFiles']>[0]) =>
  page.locator('input[type=file][multiple]').setInputFiles(files);

const open = (page: Page, id: string) => page.goto(`/activities/${id}`);

/**
The numbers of the photos on the activity, in their order.
*/
async function storedPhotos(page: Page, id: string) {
  const { images } = await getActivity(page, id);
  return images.map(({ width }) => width! - 32);
}

/**
Answers the uploads in turn: a status, `lost` for a stored photo whose answer never comes, `firewall` for a page of its
own, or undefined for the server's own answer. Returns the file name of each upload.
*/
async function answerUploads(page: Page, answers: (number | 'lost' | 'firewall' | undefined)[]) {
  const sent: string[] = [];
  await page.route('**/api/v1/activities/*/images?*', async (route) => {
    if (!isUpload(route)) {
      return route.fallback();
    }
    const answer = answers[sent.length];
    sent.push(new URL(route.request().url()).searchParams.get('filename')!);
    if (answer === undefined) {
      return route.continue();
    }
    if (answer === 'firewall') {
      return route.fulfill({
        status: 403,
        contentType: 'text/html',
        headers: { 'cf-ray': '8f1e2d3c' },
        body: '<html>',
      });
    }
    if (answer === 'lost') {
      await route.fetch();
      return route.abort('connectionreset');
    }
    await route.fulfill({ status: answer, json: { message: 'Not now' } });
  });
  return sent;
}

test('sends the photos after one that is too large @smoke', async ({ page }) => {
  const { id } = await createRun(page, 'Large photo', Date.now());
  const large = Buffer.concat([pixels(2), Buffer.alloc(25 * 1024 * 1024)]);
  await open(page, id);
  await choose(page, [photo(1), photo(2, large), photo(3)]);

  await expect(banner(page)).toHaveText('Larger than the server allows: 2.png.');
  await expect(tryAgain(page)).toBeHidden();
  await expect.poll(() => storedPhotos(page, id)).toEqual([1, 3]);
});

test('sends the photos after one that is gone from the disk', async ({ page }) => {
  const { id } = await createRun(page, 'Moved photo', Date.now());
  const directory = await mkdtemp(path.join(tmpdir(), 'kondis-photos-'));
  try {
    const paths = photos(3).map(({ name }) => path.join(directory, name));
    await Promise.all(paths.map((file, index) => writeFile(file, pixels(index + 1))));
    // The first photo waits, so that the second is still to be read when it goes.
    const waiting = Promise.withResolvers<void>();
    const asked = page.waitForRequest(/images\?.*1\.png/);
    await page.route(/images\?.*1\.png/, async (route) => {
      await waiting.promise;
      await route.continue();
    });
    await open(page, id);
    await choose(page, paths);
    await asked;
    await rm(paths[1]);
    waiting.resolve();

    await expect(banner(page)).toHaveText('The server did not accept 2.png.');
    await expect.poll(() => storedPhotos(page, id)).toEqual([1, 3]);
  } finally {
    await rm(directory, { recursive: true });
  }
});

test('sends a photo again after a lost answer without showing it twice @smoke', async ({ page }) => {
  const { id } = await createRun(page, 'Lost answer', Date.now());
  const sent = await answerUploads(page, [undefined, 'lost', 503]);
  await open(page, id);
  await choose(page, photos(3));

  await expect.poll(() => storedPhotos(page, id), { timeout: 15_000 }).toEqual([1, 2, 3]);
  expect(sent).toEqual(['1.png', '2.png', '2.png', '2.png', '3.png']);
  await expect(banner(page)).toBeHidden();
});

test('stops when the server stays away, and sends only the rest again', async ({ page }) => {
  test.setTimeout(60_000);
  const { id } = await createRun(page, 'Long outage', Date.now());
  const sent = await answerUploads(page, [undefined, 400, 502, 502, 502, 502, 502]);
  await open(page, id);
  await choose(page, photos(9));

  await expect(banner(page)).toHaveText(
    'The server did not accept 2.png. Could not upload 3.png, 4.png, 5.png, 6.png, 7.png and 2 more.',
    { timeout: 20_000 },
  );
  expect(sent).toEqual(['1.png', '2.png', '3.png', '3.png', '3.png', '3.png', '4.png']);

  await tryAgain(page).click();
  await expect(banner(page)).toHaveText('The server did not accept 2.png.');
  await expect(tryAgain(page)).toBeHidden();
  expect(sent.slice(7)).toEqual(['3.png', '4.png', '5.png', '6.png', '7.png', '8.png', '9.png']);
  await expect.poll(() => storedPhotos(page, id)).toEqual([1, 3, 4, 5, 6, 7, 8, 9]);
});

test('sends the photos after one that always fails, and offers that one again', async ({ page }) => {
  test.setTimeout(60_000);
  const { id } = await createRun(page, 'One bad photo', Date.now());
  await answerUploads(page, [undefined, 500, 500, 500, 500]);
  await open(page, id);
  await choose(page, photos(6));

  await expect(banner(page)).toHaveText('Could not upload 2.png.', { timeout: 25_000 });
  await expect.poll(() => storedPhotos(page, id)).toEqual([1, 3, 4, 5, 6]);
  await tryAgain(page).click();
  await expect.poll(() => storedPhotos(page, id)).toEqual([1, 3, 4, 5, 6, 2]);
  await expect(banner(page)).toBeHidden();
});

test('sends the photos after one that a firewall refused', async ({ page }) => {
  const { id } = await createRun(page, 'Blocked photo', Date.now());
  await answerUploads(page, [undefined, 'firewall']);
  await open(page, id);
  await choose(page, photos(3));

  await expect(banner(page)).toContainText('The server did not accept 2.png.');
  await expect(banner(page)).toContainText('Cloudflare Ray ID: 8f1e2d3c.');
  await expect(tryAgain(page)).toBeHidden();
  await expect.poll(() => storedPhotos(page, id)).toEqual([1, 3]);
});

test('stops at once when the session has ended', async ({ page }) => {
  const { id } = await createRun(page, 'Ended session', Date.now());
  const sent = await answerUploads(page, [undefined, 401]);
  await open(page, id);
  await choose(page, photos(3));

  await expect(banner(page)).toHaveText('Could not upload 2.png, 3.png.');
  await expect(tryAgain(page)).toBeHidden();
  expect(sent).toEqual(['1.png', '2.png']);
});

test('keeps the photos and their message with the activity they were chosen for @smoke', async ({ page }) => {
  const other = await createRun(page, 'Another run', Date.now() - 60_000);
  const { id } = await createRun(page, 'Run with photos', Date.now());
  const waiting = Promise.withResolvers<void>();
  const sent: string[] = [];
  await page.route('**/api/v1/activities/*/images?*', async (route) => {
    if (!isUpload(route)) {
      return route.fallback();
    }
    sent.push(route.request().url());
    await waiting.promise;
    await (sent.length === 2 ? route.fulfill({ status: 413 }) : route.continue());
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'Run with photos' }).first().click();
  await expect(page.getByRole('heading', { name: 'Run with photos', level: 1 })).toBeVisible();
  await choose(page, photos(3));
  await expect.poll(() => sent.length).toBe(1);

  await page.goBack();
  await page.getByRole('link', { name: 'Another run' }).first().click();
  await expect(page.getByRole('heading', { name: 'Another run', level: 1 })).toBeVisible();
  await expect(page.getByText('Uploading photos…')).toBeHidden();
  waiting.resolve();

  await expect.poll(() => storedPhotos(page, id)).toEqual([1, 3]);
  expect(sent.every((url) => url.includes(id))).toBe(true);
  await expect(banner(page)).toBeHidden();
  expect(await storedPhotos(page, other.id)).toEqual([]);
});
