/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import type { Page } from '@playwright/test';
import { expect, listActivities, test } from '../../browser/fixtures';

const history = '/best-efforts/ride/longest_ride';
const headers = { origin: 'http://127.0.0.1:2396' };
const day = 24 * 60 * 60_000;

/**
One ride a day, each with a longest ride and an elevation gain, the newest with number 1.
*/
async function createRides(page: Page, count: number, first = 1) {
  const numbers = Array.from({ length: count }, (_, index) => first + index);
  await Promise.all(
    numbers.map(async (number) => {
      const response = await page.request.post('/api/v1/activities', {
        headers,
        data: {
          sport: 'ride',
          name: `Ride ${number}`,
          description: null,
          tags: [],
          startedAt: new Date(Date.now() - number * day).toISOString(),
          timezoneOffsetMinutes: 0,
          metrics: {
            elapsedTime: 3600,
            movingTime: 3600,
            distance: 20_000 + ((number * 37) % 100) * 100,
            elevationGain: 100 + ((number * 53) % 100),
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
      expect(response.ok(), await response.text()).toBe(true);
    }),
  );
  // The last ranking has given every ride a place of its own.
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/activities/best-efforts/ride/longest_ride');
      const { efforts } = (await response.json()) as { efforts: { overallRank: number }[] };
      const ranks = new Set(efforts.map(({ overallRank }) => overallRank));
      return efforts.length === ranks.size && Math.max(...ranks);
    })
    .toBe(first + count - 1);
}

async function openHistory(page: Page) {
  await page.goto(history);
  await expect(page.getByTestId('progress-readout')).toBeVisible();
}

const rowsOf = (page: Page) => page.locator('[data-chart-key]');
const loadMore = (page: Page) => page.getByRole('button', { name: 'Load more', exact: true });
const scrollToEnd = (page: Page) => page.evaluate(() => scrollTo(0, document.body.scrollHeight));

/**
The row under the pinned chart, which is the one the chart reads.
*/
const rowUnderChart = (page: Page) =>
  page.evaluate(() => {
    const floor = document.querySelector('[data-testid=progress-chart]')!.getBoundingClientRect().bottom;
    const row = [...document.querySelectorAll('[data-chart-key]')].find(
      (element) => element.getBoundingClientRect().bottom > floor + 2,
    );
    return row?.textContent?.match(/Ride \d+/)?.[0];
  });

// These pages open faster than the server gives one address event tickets, and the tests after these would wait for
// theirs. No test here needs live events.
test.beforeEach(({ page }) =>
  page.route('**/api/v1/auth/activity-events-ticket', (route) => route.fulfill({ status: 503 })),
);

// Deleting a ride while the others are being ranked can fail, so those that did are tried again.
test.afterEach(async ({ page }) => {
  await page.goto('about:blank');
  for (;;) {
    const { activities } = await listActivities(page);
    if (activities.length === 0) {
      break;
    }
    for (const { id } of activities) {
      await page.request.delete(`/api/v1/activities/${id}`, { headers });
    }
  }
});

test('lists more of a long history as its end comes near', async ({ page }) => {
  await createRides(page, 120);
  await openHistory(page);
  const rows = rowsOf(page);
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toContainText('Ride 1');

  await scrollToEnd(page);
  await expect(rows).toHaveCount(100);
  await expect(rows.nth(50)).toContainText('Ride 51');
  await scrollToEnd(page);
  await expect(rows).toHaveCount(120);
  await expect(rows.last()).toContainText('Ride 120');
  await expect(loadMore(page)).toHaveCount(0);
});

test('lists more of a long history with the button when scrolling does not', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  });
  await createRides(page, 120);
  await openHistory(page);
  const rows = rowsOf(page);
  await expect(rows).toHaveCount(50);
  await scrollToEnd(page);
  await loadMore(page).click();
  await expect(rows).toHaveCount(100);
  await loadMore(page).click();
  await expect(rows).toHaveCount(120);
  await expect(loadMore(page)).toHaveCount(0);
});

test('follows the chart to an effort past the rows listed', async ({ page }) => {
  await createRides(page, 160);
  await openHistory(page);
  const readout = page.getByTestId('progress-readout');
  const plot = page.getByTestId('progress-chart').locator('.plot');

  for (const share of [0.5, 0]) {
    await plot.evaluate((element, at) => {
      element.scrollLeft = (element.scrollWidth - element.clientWidth) * at;
    }, share);
    await expect(async () => {
      const row = await rowUnderChart(page);
      expect(Number(row?.slice(5))).toBeGreaterThan(50);
      await expect(readout).toContainText(row!, { timeout: 100 });
    }).toPass();
  }
  // The chart stays where it was put instead of following a list that could not reach it.
  await page.waitForTimeout(500);
  expect(await plot.evaluate((element) => element.scrollLeft)).toBe(0);
});

test('returns from an activity to the same place in the history', async ({ page }) => {
  await createRides(page, 160);
  await openHistory(page);
  const rows = rowsOf(page);
  const row = rows.filter({ hasText: /Ride 130(?!\d)/ });
  await expect(async () => {
    await rows.last().scrollIntoViewIfNeeded();
    await expect(row).toBeAttached({ timeout: 200 });
  }).toPass();
  await row.evaluate((element) => element.scrollIntoView({ block: 'end' }));
  await page.waitForTimeout(500);
  const place = await page.evaluate(() => scrollY);
  const listed = await rows.count();

  await row.click();
  await expect(page).toHaveURL(/\/activities\//);
  await expect(rows).toHaveCount(0);
  await page.goBack();
  await expect(rows).toHaveCount(listed);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(place);
  await expect(row).toBeInViewport();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => scrollY)).toBe(place);
});

test('starts over when another effort is chosen', async ({ page }) => {
  await createRides(page, 120);
  await openHistory(page);
  const rows = rowsOf(page);
  await scrollToEnd(page);
  await expect(rows).toHaveCount(100);

  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('#effort-distance').click();
  await page.getByRole('menuitemradio', { name: 'Elevation gain' }).click();
  await expect(page).toHaveURL(/elevation_gain$/);
  await expect(page.getByRole('heading', { name: 'Your fastest Elevation gain efforts' })).toBeVisible();
  await expect(rows).toHaveCount(50);

  await page.goBack();
  await expect(page).toHaveURL(/longest_ride$/);
  await expect(rows).toHaveCount(100);
});

test('lists all of a short history', async ({ page }) => {
  await createRides(page, 49);
  await openHistory(page);
  await expect(rowsOf(page)).toHaveCount(49);
  await expect(loadMore(page)).toHaveCount(0);

  await createRides(page, 1, 50);
  await page.reload();
  await expect(rowsOf(page)).toHaveCount(50);
  await expect(loadMore(page)).toHaveCount(0);
});
