/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import type { ActivityDetailDtoOutput, ActivityListResponseDtoOutput, TakeoutImportStatusDtoOutput } from '@kondis/sdk';
import {
  test as base,
  expect,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
  type Page,
} from '@playwright/test';

type AuthState = Awaited<ReturnType<BrowserContext['storageState']>>;

// Browsers send Origin on same-origin mutating requests; Playwright's API client does not.
// SvelteKit rejects body-less POST/PUT/PATCH/DELETE without a matching Origin as CSRF.
export const origin = 'http://127.0.0.1:2396';
export const headers = { origin };

export const test = base.extend<{ imports: Set<string> }, { authState: AuthState }>({
  authState: [
    async ({ browser }, use) => {
      const page = await browser.newPage();
      await page.goto(`${origin}/login`);
      await page.locator('input[name=email]').fill('browser@example.com');
      await page.locator('input[name=password]').fill('browser-test-password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).toHaveURL(`${origin}/`);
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
          await page.request.post(`/api/v1/upload/strava/imports/${status.importId}/cancel`, { headers });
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
          const response = await page.request.delete(`/api/v1/activities/${id}`, { headers });
          expect(response.ok()).toBe(true);
        }
      }
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

export const json = async (request: Promise<APIResponse>): Promise<unknown> => {
  const response = await request;
  expect(response.ok(), `${response.status()} ${response.url()}`).toBe(true);
  return response.json();
};

/**
Registers a person, and resolves to the token of their session.
*/
export async function register(request: APIRequestContext, firstName: string, lastName: string) {
  const data = { email: `${crypto.randomUUID()}@example.com`, password: 'new-person-password', firstName, lastName };
  const session = (await json(request.post('/api/v1/auth/register', { headers, data }))) as { accessToken: string };
  return session.accessToken;
}

export const signIn = (context: BrowserContext, accessToken: string) =>
  context.addCookies([{ name: 'kondis_session', value: accessToken, url: origin }]);

/**
Lets the person on `follower` follow the one on `owner`, who accepts.
*/
export async function follow(follower: Page, owner: Page, ownerId: string) {
  await json(follower.request.post(`/api/v1/people/${ownerId}/follow-request`, { headers }));
  const requests = (await json(owner.request.get('/api/v1/follow-requests?direction=incoming'))) as { id: string }[];
  // None when an earlier try got this far.
  await Promise.all(
    requests.map(({ id }) => json(owner.request.post(`/api/v1/follow-requests/${id}/accept`, { headers }))),
  );
}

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

const noMetrics = {
  elapsedTime: null,
  movingTime: null,
  distance: null,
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
};

type NewActivity = {
  name: string;
  startedAt: number;
  sport?: string;
  metrics: Partial<Record<keyof typeof noMetrics, number>>;
  streams?: { type: string; data: number[] }[];
};

/**
Adds an activity without a file.
*/
export async function createActivity(
  { request }: Pick<Page, 'request'>,
  { name, startedAt, sport = 'run', metrics, streams = [] }: NewActivity,
) {
  const response = await request.post('/api/v1/activities', {
    headers,
    data: {
      sport,
      name,
      description: null,
      tags: [],
      startedAt: new Date(startedAt).toISOString(),
      timezoneOffsetMinutes: 0,
      metrics: { ...noMetrics, ...metrics },
      streams,
      laps: [],
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as ActivityDetailDtoOutput;
}

export const createRun = (page: Pick<Page, 'request'>, name: string, startedAt: number) =>
  createActivity(page, { name, startedAt, metrics: { elapsedTime: 1830, movingTime: 1800, distance: 6000 } });

/**
Uploads a GPX file and resolves to the id of its activity once that is stored.
*/
export async function uploadGpx(page: Page, name: string, buffer: Buffer) {
  const response = await page.request.post('/api/v1/upload/activity', {
    headers,
    multipart: { file: { name, mimeType: 'application/gpx+xml', buffer } },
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
