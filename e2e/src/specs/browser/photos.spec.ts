/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import type { ActivityDetailDtoOutput } from '@kondis/sdk';
import type { Page } from '@playwright/test';
import { expect, getActivity, test } from '../../browser/fixtures';
import { rotatedJpeg } from '../../fixtures/jpeg';
import { png } from '../../fixtures/png';

const headers = { origin: 'http://127.0.0.1:2396' };
const count = 8;

const numberedPhotos = Array.from({ length: count }, (_, index) => ({ type: 'image/png', data: png(index + 1) }));

async function createRunWithPhotos(page: Page, photos = numberedPhotos) {
  const created = await page.request.post('/api/v1/activities', {
    headers,
    data: {
      sport: 'run',
      name: 'Run with photos',
      description: null,
      tags: [],
      startedAt: new Date().toISOString(),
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
  expect(created.ok(), await created.text()).toBe(true);
  const { id } = (await created.json()) as ActivityDetailDtoOutput;
  for (const [index, { type, data }] of photos.entries()) {
    const uploaded = await page.request.post(`/api/v1/activities/${id}/images?caption=Photo ${index + 1}`, {
      headers: { ...headers, 'content-type': type },
      data,
    });
    expect(uploaded.status(), await uploaded.text()).toBe(201);
  }
  await expect
    .poll(async () => {
      const { images } = await getActivity(page, id);
      return images.filter((image) => image.status === 'ready').length;
    })
    .toBe(photos.length);
  return getActivity(page, id);
}

/**
The number of the photo for every preview the page asks for.
*/
function requestedPhotos(page: Page, activity: ActivityDetailDtoOutput) {
  const previews = activity.images.map((image) => image.preview!);
  const seen: number[] = [];
  page.on('request', (request) => {
    const index = previews.findIndex((preview) => request.url().endsWith(preview));
    if (index !== -1) {
      seen.push(index + 1);
    }
  });
  return seen;
}

const eager = (...numbers: number[]) =>
  Array.from({ length: count }, (_, index) => (numbers.includes(index + 1) ? 'eager' : 'lazy'));

const gallery = (page: Page) => page.getByRole('region', { name: 'Swipeable activity photos' });
const loadingModes = (page: Page) =>
  gallery(page)
    .locator('img')
    .evaluateAll((images) => images.map((image) => image.getAttribute('loading')));
const isLoaded = (page: Page, number: number) =>
  gallery(page)
    .getByRole('img', { name: `Photo ${number}`, exact: true })
    .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0);
/**
How far the gallery still has to scroll to a photo, in pixels.
*/
const distanceTo = (page: Page, number: number) =>
  gallery(page).evaluate(
    (element, index) =>
      Math.abs(element.children[index].getBoundingClientRect().left - element.getBoundingClientRect().left),
    number - 1,
  );

test('loads the shown photo and its neighbours, and the others as they come closer @smoke', async ({ page }) => {
  const activity = await createRunWithPhotos(page);
  const rendered = await page.request.get(`/activities/${activity.id}`);
  const html = await rendered.text();
  const tags = (html.match(/<img\b[^>]*>/g) ?? []).filter((tag) => tag.includes('alt="Photo '));
  expect(tags.map((tag) => /\bloading="(\w+)"/.exec(tag)?.[1])).toEqual(eager(1, 2));

  const requested = requestedPhotos(page, activity);
  await page.goto(`/activities/${activity.id}`);
  await page.waitForLoadState('networkidle');
  expect(await loadingModes(page)).toEqual(eager(1, 2));
  // Browsers also fetch lazy images a little outside the view, so only the far ones are certain.
  expect(requested).toEqual(expect.arrayContaining([1, 2]));
  expect(requested.filter((number) => number > 5)).toEqual([]);

  const next = page.getByRole('button', { name: 'Next image' });
  for (let number = 2; number <= 4; number++) {
    await expect.poll(() => isLoaded(page, number)).toBe(true);
    await next.click();
    // The counter goes back to the last photo while the gallery scrolls, and a click on Next is lost until then.
    await expect.poll(() => distanceTo(page, number)).toBeLessThan(1);
    await expect(page.getByText(`${number} / ${count}`)).toBeVisible();
    await expect.poll(() => loadingModes(page)).toEqual(eager(...[1, 2, 3, 4, 5].slice(0, number + 1)));
  }

  await gallery(page).evaluate((element) => element.scrollTo({ left: element.scrollWidth, behavior: 'instant' }));
  await expect(page.getByText(`${count} / ${count}`)).toBeVisible();
  await expect.poll(() => loadingModes(page)).toEqual(eager(1, 2, 3, 4, 5, count - 1, count));
  await expect.poll(() => isLoaded(page, count)).toBe(true);
  await expect.poll(() => isLoaded(page, count - 1)).toBe(true);
});

test('leaves far photos alone when the activity is opened from the feed @smoke', async ({ page }) => {
  const activity = await createRunWithPhotos(page);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const requested = requestedPhotos(page, activity);
  await page.getByRole('link', { name: activity.name! }).first().click();
  await expect(gallery(page)).toBeVisible();
  await expect.poll(() => isLoaded(page, 1)).toBe(true);
  await expect.poll(() => isLoaded(page, 2)).toBe(true);
  expect(await loadingModes(page)).toEqual(eager(1, 2));
  await page.waitForLoadState('networkidle');
  expect(requested.filter((number) => number > 5)).toEqual([]);
});

test('asks for a photo once, also while the gallery is scrolling @smoke', async ({ page }) => {
  const activity = await createRunWithPhotos(page);
  // Slow photos are still on their way while the gallery scrolls past them.
  await page.route(/\/activity-images\/.*\/preview/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  const requested = requestedPhotos(page, activity);
  await page.goto(`/activities/${activity.id}`);
  for (let number = 2; number <= count; number++) {
    await page.getByRole('button', { name: 'Next image' }).click();
    await expect.poll(() => distanceTo(page, number)).toBeLessThan(1);
  }
  await expect.poll(() => isLoaded(page, count)).toBe(true);
  expect(requested.toSorted((a, b) => a - b)).toEqual(Array.from({ length: count }, (_, index) => index + 1));
});

test('shows the smaller photo in the viewer until the original is there @smoke', async ({ page, browserName }) => {
  const activity = await createRunWithPhotos(page);
  const [first, second] = activity.images;
  const held = Promise.withResolvers<void>();
  await page.route(/\/activity-images\/.*\/original$/, async (route) => {
    await held.promise;
    try {
      await route.continue();
    } catch {
      // The viewer dropped this request.
    }
  });
  const dropped: string[] = [];
  page.on('requestfailed', (request) => {
    dropped.push(new URL(request.url()).pathname);
  });
  const asked = page.waitForRequest((request) => request.url().endsWith(first.original!));
  await page.goto(`/activities/${activity.id}`);
  await page.getByRole('button', { name: 'Photo 1', exact: true }).click();
  const viewer = page.getByRole('dialog');
  const shown = (number: number) => viewer.getByRole('img', { name: `Photo ${number}`, exact: true });
  await expect(shown(1)).toHaveAttribute('src', first.preview!);
  await asked;
  await viewer.getByRole('button', { name: 'Next image' }).click();
  await expect(shown(2)).toHaveAttribute('src', second.preview!);
  await expect.poll(() => shown(2).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  // WebKit finishes a download that nothing waits for.
  if (browserName !== 'webkit') {
    await expect.poll(() => dropped).toContain(first.original!);
  }
  held.resolve();
  await expect(shown(2)).toHaveAttribute('src', second.original!);
});

test('keeps the smaller photo when the original does not load @smoke', async ({ page }) => {
  const activity = await createRunWithPhotos(page);
  await page.route(/\/activity-images\/.*\/original$/, (route) => route.abort());
  await page.goto(`/activities/${activity.id}`);
  const failed = page.waitForEvent('requestfailed', (request) => request.url().endsWith(activity.images[0].original!));
  await page.getByRole('button', { name: 'Photo 1', exact: true }).click();
  await failed;
  const photo = page.getByRole('dialog').getByRole('img', { name: 'Photo 1', exact: true });
  await expect(photo).toHaveAttribute('src', activity.images[0].preview!);
  await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
});

test('keeps a rotated photo in its place when the original replaces the smaller one @smoke', async ({ page }) => {
  const activity = await createRunWithPhotos(page, [{ type: 'image/jpeg', data: rotatedJpeg() }]);
  const [image] = activity.images;
  const held = Promise.withResolvers<void>();
  await page.route(/\/activity-images\/.*\/original$/, async (route) => {
    await held.promise;
    await route.continue();
  });
  await page.goto(`/activities/${activity.id}`);
  await page.getByRole('button', { name: 'Photo 1', exact: true }).click();
  const photo = page.getByRole('dialog').getByRole('img', { name: 'Photo 1', exact: true });
  const isShown = () => photo.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0);
  await expect(photo).toHaveAttribute('src', image.preview!);
  await expect.poll(isShown).toBe(true);
  const before = (await photo.boundingBox())!;
  expect(before.height).toBeGreaterThan(before.width);

  held.resolve();
  await expect(photo).toHaveAttribute('src', image.original!);
  await expect.poll(isShown).toBe(true);
  expect(await photo.boundingBox()).toEqual(before);
});

test('keeps moved and removed photos when the activity is saved again', async ({ page }) => {
  const activity = await createRunWithPhotos(page, numberedPhotos.slice(0, 3));
  const photosOnServer = async () => {
    const { images } = await getActivity(page, activity.id);
    return images.map(({ caption }) => caption);
  };
  const shown = gallery(page).locator('img');
  const save = async () => {
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByPlaceholder('Activity name', { exact: true })).toBeHidden();
  };
  const edit = page.getByRole('button', { name: 'Edit activity metadata', exact: true });
  await page.goto(`/activities/${activity.id}`);
  await edit.click();
  await page.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
  await page.getByRole('button', { name: 'Move down', exact: true }).first().click();
  await save();
  await expect.poll(photosOnServer).toEqual(['Photo 3', 'Photo 2']);
  await expect(shown).toHaveCount(2);

  // A live update after the save fetches the photos again. Without it the page keeps what it has.
  await page.waitForLoadState('networkidle');
  await page.route(`**/api/v1/activities/${activity.id}/images`, (route) => route.abort());
  await edit.click();
  await page.getByPlaceholder('Activity name', { exact: true }).fill('Renamed');
  await save();
  await expect(page.getByRole('heading', { name: 'Renamed', level: 1 })).toBeVisible();
  await expect(shown).toHaveCount(2);
  await expect(shown.first()).toHaveAttribute('alt', 'Photo 3');
  await expect(shown.last()).toHaveAttribute('alt', 'Photo 2');
  expect(await photosOnServer()).toEqual(['Photo 3', 'Photo 2']);
});
