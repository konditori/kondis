/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import type { ActivityDtoOutput, MatchedRouteListResponseDtoOutput } from '@kondis/sdk';
import type { Page } from '@playwright/test';
import { expect, listActivities, test } from '../../browser/fixtures';
import { loadMore, rowsOf, rowUnderChart, scrollToEnd, withoutScrollLoading } from '../../browser/history';

const headers = { origin: 'http://127.0.0.1:2396' };
const day = 24 * 60 * 60_000;
const newest = Date.UTC(2025, 11, 30, 12);
// Two kilometres north, a point every 20 metres and 8 seconds.
const steps = Array.from({ length: 101 }, (_, index) => index);
const streams = [
  { type: 'time', data: steps.map((step) => step * 8) },
  { type: 'latitude', data: steps.map((step) => 59.3 + step * 0.00018) },
  { type: 'longitude', data: steps.map(() => 18.06) },
];

/**
A run every third day on the same route, the newest with number 1 and the fastest with number 100. The first 122 are
of 2025. Returns the ids, newest first, once all of them match.
*/
async function createRuns(page: Page, count: number): Promise<string[]> {
  const ids = await Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const number = index + 1;
      const response = await page.request.post('/api/v1/activities', {
        headers,
        data: {
          sport: 'run',
          name: `Run ${number}`,
          description: null,
          tags: [],
          startedAt: new Date(newest - index * 3 * day).toISOString(),
          timezoneOffsetMinutes: 0,
          metrics: {
            elapsedTime: 800,
            movingTime: 800,
            distance: 2000,
            elevationGain: null,
            elevationLoss: null,
            avgSpeed: number === 100 ? 3 : 2.5 + ((number * 37) % 200) / 1000,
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
          streams,
          laps: [],
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      return ((await response.json()) as ActivityDtoOutput).id;
    }),
  );
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/v1/activities/${ids[0]}/matched-routes`);
      return ((await response.json()) as MatchedRouteListResponseDtoOutput).activities?.length;
    })
    .toBe(count);
  return ids;
}

async function openRoute(page: Page, id: string) {
  await page.goto(`/activities/${id}/matched-routes`);
  await expect(page.getByTestId('progress-readout')).toBeVisible();
}

// These pages open faster than the server gives one address event tickets, and the tests after these would wait for
// theirs. No test here needs live events.
test.beforeEach(({ page }) =>
  page.route('**/api/v1/auth/activity-events-ticket', (route) => route.fulfill({ status: 503 })),
);

// Deleting a run while the others are being ranked can fail, so those that did are tried again.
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

test('lists more of a long route as its end comes near, with the best of each year', async ({ page }) => {
  const ids = await createRuns(page, 160);
  await openRoute(page, ids[0]);
  const rows = rowsOf(page);
  const years = page.getByRole('heading', { level: 3 });
  // The fastest run of the year is not listed yet, but its heading and the text above know of every run.
  const best = page.getByRole('region', { name: '2025' }).getByText('Best 5:33 min/km', { exact: true });
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toContainText('Run 1');
  await expect(rows.first()).toContainText('This run');
  await expect(page.getByText('across 160 activities')).toBeVisible();
  await expect(years).toHaveText(['2025']);
  await expect(best).toBeVisible();

  await scrollToEnd(page);
  await expect(rows).toHaveCount(100);
  await expect(rows.nth(50)).toContainText('Run 51');
  await scrollToEnd(page);
  await expect(rows).toHaveCount(150);
  await scrollToEnd(page);
  await expect(rows).toHaveCount(160);
  await expect(rows.last()).toContainText('Run 160');
  await expect(loadMore(page)).toHaveCount(0);
  await expect(years).toHaveText(['2025', '2024']);
  await expect(best).toHaveCount(1);
});

test('lists more of a long route with the keyboard when scrolling does not', async ({ page }) => {
  await withoutScrollLoading(page);
  const ids = await createRuns(page, 120);
  await openRoute(page, ids[0]);
  const rows = rowsOf(page);
  await expect(rows).toHaveCount(50);
  await rows.last().focus();
  await page.keyboard.press('Tab');
  await expect(loadMore(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(100);
  await loadMore(page).click();
  await expect(rows).toHaveCount(120);
  await expect(loadMore(page)).toHaveCount(0);
});

test('follows the chart to a run past the rows listed', async ({ page }) => {
  const ids = await createRuns(page, 160);
  // The chart opens on the run the page was opened from, although its row is not listed yet.
  await openRoute(page, ids[119]);
  const readout = page.getByTestId('progress-readout');
  await expect(readout).toContainText('Run 120');
  await expect(rowsOf(page)).toHaveCount(50);

  await openRoute(page, ids[0]);
  const plot = page.getByTestId('progress-chart').locator('.plot');
  await plot.evaluate((element) => (element.scrollLeft = 0));
  await expect(async () => {
    const name = await rowUnderChart(page);
    const text = await readout.textContent({ timeout: 100 });
    const row = Number(name?.slice(4));
    const read = Number(text?.match(/Run (\d+)/)?.[1]);
    expect(row).toBeGreaterThan(50);
    // The chart reads the nearest run, so between two rows it can be the next one.
    expect(Math.abs(read - row)).toBeLessThanOrEqual(1);
  }).toPass();
  // The chart stays where it was put instead of following a list that could not reach it.
  await page.waitForTimeout(500);
  expect(await plot.evaluate((element) => element.scrollLeft)).toBe(0);
});

test('returns from an activity to the same place on the route', async ({ page }) => {
  const ids = await createRuns(page, 160);
  await openRoute(page, ids[0]);
  const rows = rowsOf(page);
  const row = rows.filter({ hasText: /Run 130(?!\d)/ });
  await expect(async () => {
    await rows.last().scrollIntoViewIfNeeded();
    await expect(row).toBeAttached({ timeout: 200 });
  }).toPass();
  await row.evaluate((element) => element.scrollIntoView({ block: 'end' }));
  await page.waitForTimeout(500);
  const place = await page.evaluate(() => scrollY);
  const listed = await rows.count();

  await row.click();
  await expect(page).toHaveURL(new RegExp(`/activities/${ids[129]}$`));
  await expect(rows).toHaveCount(0);
  await page.goBack();
  await expect(rows).toHaveCount(listed);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(place);
  await expect(row).toBeInViewport();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => scrollY)).toBe(place);
});
