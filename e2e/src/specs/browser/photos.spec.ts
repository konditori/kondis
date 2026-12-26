/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import type { ActivityDetailDtoOutput } from '@kondis/sdk';
import type { Locator, Page } from '@playwright/test';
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
// Opening the viewer scrolls the page, which does not move the photo in it.
const placeOnPage = (image: Locator) =>
  image.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y: Math.round(y + window.scrollY), width, height };
  });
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

test('a feed card loads the medium size, which stays in the gallery until the preview is there @smoke', async ({
  page,
}) => {
  const activity = await createRunWithPhotos(page, numberedPhotos.slice(0, 2));
  const [first] = activity.images;
  expect(first.medium).toMatch(/\/medium$/);
  const requested = requestedPhotos(page, activity);
  const held = Promise.withResolvers<void>();
  const original = Promise.withResolvers<void>();
  await page.route(/\/activity-images\/.*\/(preview|original)$/, async (route) => {
    await (route.request().url().endsWith('/original') ? original : held).promise;
    await route.continue();
  });

  await page.goto('/');
  const card = page.getByRole('article').filter({ has: page.locator(`a[href="/activities/${activity.id}"]`) });
  const picture = card.getByRole('img', { name: 'Photo 1', exact: true });
  await expect(picture).toHaveAttribute('src', first.medium!);
  await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  expect(requested).toEqual([]);

  await card.getByRole('link', { name: activity.name! }).first().click();
  const shown = gallery(page).getByRole('img', { name: 'Photo 1', exact: true });
  await expect(shown).toHaveAttribute('src', first.preview!);
  await expect(shown).toHaveCSS('background-image', new RegExp(first.medium!));
  const place = await placeOnPage(shown);

  // So does the full-screen viewer when it is opened as early.
  await shown.click();
  const viewed = page.getByRole('dialog').getByRole('img', { name: 'Photo 1', exact: true });
  await expect(viewed).toHaveAttribute('src', first.preview!);
  await expect(viewed).toHaveCSS('background-image', new RegExp(first.medium!));
  const viewedPlace = await viewed.boundingBox();

  held.resolve();
  await expect.poll(() => viewed.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  expect(await viewed.boundingBox()).toEqual(viewedPlace);
  original.resolve();
  await expect(viewed).toHaveAttribute('src', first.original!);
  // Nothing of it shows behind a photo that is partly see-through.
  await expect(viewed).toHaveCSS('background-image', 'none');
  expect(await viewed.boundingBox()).toEqual(viewedPlace);
  await page.keyboard.press('Escape');
  await expect.poll(() => isLoaded(page, 1)).toBe(true);
  expect(await placeOnPage(shown)).toEqual(place);
  await expect.poll(() => isLoaded(page, 2)).toBe(true);

  // Without a card that loaded it, the gallery does not ask for the medium size.
  await page.goto('about:blank');
  await page.goto(`/activities/${activity.id}`);
  await expect.poll(() => isLoaded(page, 1)).toBe(true);
  await expect(shown).toHaveCSS('background-image', 'none');
});

test('asks for the first preview as soon as the card is opened, and only then @smoke', async ({ page }) => {
  const activity = await createRunWithPhotos(page, numberedPhotos.slice(0, 2));
  const requested = requestedPhotos(page, activity);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const card = page.getByRole('article').filter({ has: page.locator(`a[href="/activities/${activity.id}"]`) });
  await card.getByRole('img', { name: 'Photo 1', exact: true }).hover();
  await page.mouse.wheel(0, 300);
  // Pointing at a card loads the code of its page. Firefox reports an error when the reload below cuts that off.
  await page.waitForTimeout(1000);
  expect(requested).toEqual([]);

  // The photo does not wait for the page.
  const held = Promise.withResolvers<void>();
  const photo = Promise.withResolvers<void>();
  await page.route(`**${activity.images[0].preview}`, async (route) => {
    await photo.promise;
    await route.continue();
  });
  await page.route(`**/activities/${activity.id}/__data.json*`, async (route) => {
    await held.promise;
    await route.continue();
  });
  await page.reload();
  await page.waitForLoadState('networkidle');
  await card.getByRole('link', { name: activity.name! }).first().click();
  await expect.poll(() => requested).toEqual([1]);
  expect(new URL(page.url()).pathname).toBe('/');

  // The next photo waits for it, until someone moves on.
  held.resolve();
  await expect(gallery(page)).toBeVisible();
  await page.waitForTimeout(500);
  expect(requested).toEqual([1]);
  await page.getByRole('button', { name: 'Next image' }).click();
  await expect.poll(() => isLoaded(page, 2)).toBe(true);
  photo.resolve();
  await expect.poll(() => isLoaded(page, 1)).toBe(true);
  expect(requested).toEqual([1, 2]);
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
