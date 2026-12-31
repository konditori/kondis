/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import type { ActivityDetailDtoOutput, ActivityListResponseDtoOutput, TakeoutImportStatusDtoOutput } from '@kondis/sdk';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';

type AuthState = Awaited<ReturnType<BrowserContext['storageState']>>;

// Browsers send Origin on same-origin mutating requests; Playwright's API client does not.
// SvelteKit rejects body-less POST/PUT/PATCH/DELETE without a matching Origin as CSRF.
const sameOrigin = { headers: { origin: 'http://127.0.0.1:2396' } };
export const test = base.extend<{ imports: Set<string> }, { authState: AuthState }>({
  authState: [
    async ({ browser }, use) => {
      const page = await browser.newPage();
      await page.goto('http://127.0.0.1:2396/login');
      await page.locator('input[name=email]').fill('browser@example.com');
      await page.locator('input[name=password]').fill('browser-test-password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).toHaveURL('http://127.0.0.1:2396/');
      const state = await page.context().storageState();
      await page.close();
      await use(state);
    },
    { scope: 'worker' },
  ],
  storageState: ({ authState }, use) => use(authState),
  // Until a page has hydrated its buttons have no handlers and a click does nothing, so opening one waits for that.
  page: async ({ page }, use) => {
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
      const response = await goto(url, options);
      if (url !== 'about:blank') {
        await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
      }
      return response;
    };
    await use(page);
  },
  imports: [
    async ({ page }, use, info) => {
      const ids = new Set<string>();
      const errors: string[] = [];
      page.on('pageerror', (error) => {
        errors.push(error.message);
      });
      page.on('request', (request) => {
        const match = new URL(request.url()).pathname.match(/\/upload\/strava\/imports\/([\da-f-]{36})/);
        if (match) {
          ids.add(match[1]);
        }
      });
      await use(ids);
      const snapshots = await Promise.all([...ids].map((id) => getStatus(page, id)));
      if (info.status !== info.expectedStatus) {
        await info.attach('import-status', {
          body: JSON.stringify(snapshots, undefined, 2),
          contentType: 'application/json',
        });
        await info.attach('browser-errors', { body: errors.join('\n'), contentType: 'text/plain' });
      }
      // Stop browser work before draining accepted jobs, then delete only this test account's activities.
      await page.goto('about:blank');
      for (const status of snapshots) {
        if (!['completed', 'failed', 'cancelled'].includes(status.status)) {
          await page.request.post(`/api/v1/upload/strava/imports/${status.importId}/cancel`, sameOrigin);
        }
        await expect
          .poll(async () => {
            const current = await getStatus(page, status.importId);
            return current.processed >= current.uploaded;
          })
          .toBe(true);
      }
      for (;;) {
        const { activities } = await listActivities(page);
        if (activities.length === 0) {
          break;
        }
        for (const { id } of activities) {
          const response = await page.request.delete(`/api/v1/activities/${id}`, sameOrigin);
          expect(response.ok()).toBe(true);
        }
      }
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

async function read<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`/api/v1${path}`);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}
export const getStatus = (page: Page, id: string) =>
  read<TakeoutImportStatusDtoOutput>(page, `/upload/strava/imports/${id}`);
export const listActivities = (page: Page) => read<ActivityListResponseDtoOutput>(page, '/activities');
export const getActivity = (page: Page, id: string) => read<ActivityDetailDtoOutput>(page, `/activities/${id}`);

export async function openTakeoutPage(page: Page) {
  await page.goto('/settings');
  await page.getByRole('link', { name: /Import from Strava/ }).click();
  await expect(page.getByLabel('Import from Strava', { exact: true })).toBeAttached();
}
/**
Choose a takeout on the import page, which starts the upload; resolves to the new import's id.
*/
export async function startImport(page: Page, path: string): Promise<string> {
  const created = page.waitForResponse(
    (response) => response.url().endsWith('/upload/strava/imports') && response.request().method() === 'POST',
  );
  await page.getByLabel('Import from Strava', { exact: true }).setInputFiles(path);
  const response = await created;
  expect(response.status()).toBe(201);
  return ((await response.json()) as { importId: string }).importId;
}
export async function importTakeout(page: Page, path: string): Promise<string> {
  await openTakeoutPage(page);
  return startImport(page, path);
}
const successfulImport = { total: 5, processed: 5, failed: 0, duplicates: 0 };
export async function finishImport(page: Page, id: string, counts = successfulImport) {
  await expect.poll(() => getStatus(page, id), { timeout: 30_000 }).toMatchObject({ status: 'completed', ...counts });
  await expect(page.getByRole('heading', { name: 'Import finished', exact: true })).toBeVisible();
}
/**
The figure under a label in the import card's summary.
*/
export const stat = (page: Page, label: string) =>
  page
    .getByRole('term')
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator('xpath=following-sibling::dd[1]');

export { expect } from '@playwright/test';

export async function activityCount(page: Page) {
  const result = await listActivities(page);
  return result.total;
}

export async function createRun(page: Pick<Page, 'request'>, name: string, startedAt: number) {
  const response = await page.request.post('/api/v1/activities', {
    ...sameOrigin,
    data: {
      sport: 'run',
      name,
      description: null,
      tags: [],
      startedAt: new Date(startedAt).toISOString(),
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
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as ActivityDetailDtoOutput;
}

/**
The text of every activity card the open page draws from now on, also of the ones that are gone again at once.
*/
export async function drawnCards(page: Page) {
  const drawn: string[] = [];
  await page.exposeFunction('sawCard', (text: string) => {
    drawn.push(text);
  });
  await page.evaluate(() => {
    const { sawCard } = globalThis as unknown as { sawCard: (text: string) => void };
    new MutationObserver(() => {
      for (const card of document.querySelectorAll('.activity-card')) {
        sawCard(card.textContent ?? '');
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  return drawn;
}
