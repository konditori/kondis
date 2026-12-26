/* eslint-disable unicorn/no-null -- The API takes missing metrics as JSON null, not undefined. */
import {
  request,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test';
import { expect, test } from '../../browser/fixtures';

const origin = 'http://127.0.0.1:2396';
const headers = { origin };
const password = 'browser-test-password';

type Account = { id: string; token: string; name: string; api: APIRequestContext };

/**
An account of its own: an administrator creates it, as registering is limited.
*/
async function account(admin: Page, firstName: string): Promise<Account> {
  const lastName = crypto.randomUUID().slice(0, 8);
  const data = { email: `${firstName}-${lastName}@example.com`.toLowerCase(), password, firstName, lastName };
  const created = await admin.request.post('/api/v1/users', { headers, data });
  expect(created.status(), await created.text()).toBe(201);
  const login = await admin.request.post('/api/v1/auth/login', { headers, data: { email: data.email, password } });
  expect(login.ok(), await login.text()).toBe(true);
  const session = (await login.json()) as { accessToken: string; user: { id: string } };
  const token = session.accessToken;
  // The session of `admin` wins over an authorization header, so this one gets its own.
  const api = await request.newContext({
    baseURL: origin,
    extraHTTPHeaders: { ...headers, cookie: `kondis_session=${token}` },
  });
  return { id: session.user.id, token, name: `${firstName} ${lastName}`, api };
}

async function signedIn(browser: Browser, { token }: Account, options: BrowserContextOptions = {}, timeZone = 'UTC') {
  const context = await browser.newContext({
    baseURL: origin,
    storageState: { cookies: [], origins: [] },
    timezoneId: 'UTC',
    ...options,
  });
  await context.addCookies([
    { name: 'kondis_session', value: token, url: origin },
    { name: 'kondis_time_zone', value: encodeURIComponent(timeZone), url: origin },
  ]);
  return context;
}

const post = async ({ api }: Account, path: string, data?: object) => {
  const response = await api.post(`/api/v1${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
};

const addRun = (owner: Account, name: string, startedAt: string, timezoneOffsetMinutes: number | null = 0) =>
  post(owner, '/activities', {
    sport: 'run',
    name,
    description: null,
    tags: [],
    startedAt,
    timezoneOffsetMinutes,
    metrics: {
      elapsedTime: 1800,
      movingTime: 1800,
      distance: 6000,
      elevationGain: null,
      elevationLoss: null,
      avgSpeed: 6000 / 1800,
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
  });

async function follow(viewer: Account, target: Account) {
  await post(viewer, `/people/${target.id}/follow-request`);
  const response = await target.api.get('/api/v1/follow-requests?direction=incoming');
  const [asked] = (await response.json()) as { id: string }[];
  await post(target, `/follow-requests/${asked.id}/accept`);
}

const unread = async ({ api }: Account) => {
  const response = await api.get('/api/v1/notifications');
  const { unreadCount } = (await response.json()) as { unreadCount: number };
  return unreadCount;
};

/**
The requests a page makes for the answers that it shows. The top bar asks for 21 notifications of its own.
*/
function reads(page: Page) {
  const seen: string[] = [];
  page.on('request', (request) => {
    const { pathname, searchParams } = new URL(request.url());
    if (/\/api\/v1\/(people|notifications)/.test(pathname) && searchParams.get('limit') !== '21') {
      seen.push(`${request.method()} ${pathname}`);
    }
  });
  return seen;
}

const hydrated = (page: Page) => expect(page.locator('html[data-hydrated]')).toBeAttached();
const row = (page: Page, name: string) => page.getByTestId('log-row').filter({ hasText: name });

/**
What someone reads in the row of an activity, and above its month.
*/
async function readLog(page: Page, name: string) {
  await expect(row(page, name)).toBeVisible();
  const day = await row(page, name).locator('time').innerText();
  const month = page.locator('section[aria-labelledby^="month-"]').filter({ has: row(page, name) });
  const totals = await month.getByTestId('month-totals').locator('li').allInnerTexts();
  return { day: day.replaceAll(/\s+/g, ' '), month: await month.getByRole('heading').innerText(), totals };
}

async function knownZone(page: Page) {
  const cookies = await page.context().cookies();
  return cookies.find(({ name }) => name === 'kondis_time_zone')?.value;
}

test.describe('a new document', () => {
  let owner: Account;
  let viewer: Account;
  let contexts: BrowserContext[] = [];
  const open = async (
    browser: Browser,
    ...rest: Parameters<typeof signedIn> extends [Browser, ...infer R] ? R : never
  ) => {
    const context = await signedIn(browser, ...rest);
    contexts.push(context);
    return context.newPage();
  };

  test.beforeEach(async ({ page }) => {
    owner = await account(page, 'Olle');
    viewer = await account(page, 'Vera');
  });
  test.afterEach(async () => {
    await Promise.all([...contexts.map((context) => context.close()), owner.api.dispose(), viewer.api.dispose()]);
    contexts = [];
  });

  test('@smoke has its content before its scripts run, and does not ask for it again', async ({ browser }) => {
    await addRun(owner, 'First run', '2026-06-10T10:00:00.000Z');
    await follow(viewer, owner);
    const pages = [
      { who: owner, path: '/you', content: 'First run' },
      { who: viewer, path: `/people/${owner.id}`, content: 'First run' },
      { who: viewer, path: '/people', content: owner.name },
      { who: owner, path: '/notifications', content: `${viewer.name} sent you a follow request.` },
    ];
    const before = await unread(owner);
    expect(before).toBe(1);
    for (const { who, path, content } of pages) {
      const still = await open(browser, who, { javaScriptEnabled: false });
      await still.goto(path);
      await expect(still.getByRole('main').getByText(content)).toBeVisible();
      await expect(still.getByText(/^Loading/)).toHaveCount(0);
    }
    // Only reading: nobody has opened the list.
    expect(await unread(owner)).toBe(before);

    for (const { who, path, content } of pages) {
      const tab = await open(browser, who);
      const errors: string[] = [];
      tab.on('pageerror', (error) => {
        errors.push(error.message);
      });
      const asked = reads(tab);
      await tab.goto(path);
      await hydrated(tab);
      await tab.waitForLoadState('networkidle');
      await expect(tab.getByRole('main').getByText(content)).toBeVisible();
      expect(asked).toEqual(path === '/notifications' ? ['PATCH /api/v1/notifications/read'] : []);
      expect(errors).toEqual([]);
    }
    await expect.poll(() => unread(owner)).toBe(0);
  });

  test('shows the notifications before they are marked as read, and also when that fails', async ({ browser }) => {
    await post(viewer, `/people/${owner.id}/follow-request`);
    const tab = await open(browser, owner);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await tab.route('**/api/v1/notifications/read', async (route) => {
      await held;
      await route.fulfill({ status: 503 });
    });
    const text = tab.getByRole('main').getByText('sent you a follow request.');
    const marked = tab.waitForRequest('**/api/v1/notifications/read');
    // From another page too, where the browser asks for the list.
    await tab.goto('/people');
    await hydrated(tab);
    await tab.getByRole('button', { name: 'Open notifications' }).hover();
    await tab.evaluate(() => {
      const link = document.createElement('a');
      link.href = '/notifications';
      link.textContent = 'To the list';
      document.querySelector('main')!.prepend(link);
    });
    await tab.getByRole('link', { name: 'To the list' }).click();
    await marked;
    await expect(text).toBeVisible();
    const answered = tab.waitForResponse('**/api/v1/notifications/read');
    release();
    await answered;
    await expect(text).toBeVisible();
    await expect(tab.getByText('Something went wrong')).toHaveCount(0);
  });

  test('puts an activity on the day of the browser in any time zone', async ({ browser }) => {
    // Saved without an offset, close to the end of a month in all of these zones.
    await addRun(owner, 'Late run', '2026-05-31T23:30:00.000Z', null);
    await addRun(owner, 'Early run', '2026-05-31T04:00:00.000Z', null);
    // `told` is what the server knows from before: the wrong zone, nothing, or one that does not exist.
    const cases = [
      { timezoneId: 'Europe/Stockholm', locale: 'en-US', day: 'Mon 1', month: 'June 2026', told: 'Asia/Tokyo' },
      { timezoneId: 'America/Los_Angeles', locale: 'en-US', day: 'Sun 31', month: 'May 2026', told: '' },
      { timezoneId: 'Pacific/Auckland', locale: 'sv-SE', day: 'mån 1', month: 'Juni 2026', told: 'Mars/Olympus' },
    ];
    for (const { timezoneId, locale, day, month, told } of cases) {
      const still = await open(browser, owner, { timezoneId, locale, javaScriptEnabled: false }, timezoneId);
      await still.goto('/you');
      const drawn = await readLog(still, 'Late run');
      expect(drawn).toMatchObject({ day, month });

      const tab = await open(browser, owner, { timezoneId, locale }, told);
      await tab.goto('/you');
      await hydrated(tab);
      await expect.poll(() => readLog(tab, 'Late run')).toEqual(drawn);
      await expect.poll(() => knownZone(tab)).toBe(encodeURIComponent(timezoneId));
    }
  });

  test('shows no log until the server knows the time zone', async ({ browser }) => {
    await addRun(owner, 'Late run', '2026-05-31T23:30:00.000Z', null);
    const still = await open(browser, owner, { javaScriptEnabled: false }, '');
    await still.goto('/you');
    await expect(still.getByRole('heading', { name: owner.name })).toBeVisible();
    await expect(still.getByText('Loading profile')).toBeVisible();
    await expect(still.getByTestId('log-row')).toHaveCount(0);

    const tab = await open(browser, owner, {}, '');
    const asked = reads(tab);
    await tab.goto('/you');
    await expect(row(tab, 'Late run')).toBeVisible();
    expect(asked).toEqual([`GET /api/v1/people/${owner.id}/activities/totals`]);
  });

  test('a person who does not exist, is not followed or is blocked looks as in the app', async ({ browser }) => {
    await addRun(owner, 'Hidden run', '2026-06-10T10:00:00.000Z');
    const tab = await open(browser, viewer);
    await tab.goto(`/people/${crypto.randomUUID()}`);
    await expect(tab.getByRole('heading', { name: 'Profile unavailable' })).toBeVisible();

    const asked = reads(tab);
    await tab.goto(`/people/${owner.id}`);
    await hydrated(tab);
    await expect(tab.getByText('Follow to see activities', { exact: true })).toBeVisible();
    await tab.getByRole('button', { name: 'Block' }).click();
    await expect(tab.getByRole('button', { name: 'Unblock' })).toBeVisible();
    await tab.reload();
    await hydrated(tab);
    await expect(tab.getByRole('button', { name: 'Unblock' })).toBeVisible();
    await expect(tab.getByText('Hidden run')).toHaveCount(0);
    expect(asked).toEqual([`PUT /api/v1/people/${owner.id}/block`]);
    await tab.getByRole('button', { name: 'Unblock' }).click();
    await expect(tab.getByText('Follow to see activities', { exact: true })).toBeVisible();
  });

  test('leads to the login page when the session has ended', async ({ browser }) => {
    const tab = await open(browser, { ...owner, token: 'ended' });
    for (const path of ['/you', `/people/${viewer.id}`, '/people', '/notifications']) {
      await tab.goto(path);
      await expect(tab).toHaveURL(`${origin}/login`);
    }
  });

  test('a click in the app opens the page before its answers are there', async ({ browser }) => {
    await addRun(owner, 'First run', '2026-06-10T10:00:00.000Z');
    const tab = await open(browser, owner);
    await tab.goto('/best-efforts');
    await hydrated(tab);
    const navigation = tab.getByRole('navigation', { name: 'Primary navigation' });
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await tab.route(/\/api\/v1\/people/, async (route) => {
      await held;
      await route.continue();
    });
    await navigation.getByRole('link', { name: 'You' }).click();
    await expect(tab).toHaveURL(`${origin}/you`);
    await expect(tab.getByText('Loading profile')).toBeVisible();
    await navigation.getByRole('link', { name: 'People' }).click();
    await expect(tab).toHaveURL(`${origin}/people`);
    await expect(tab.getByRole('heading', { name: 'People' })).toBeVisible();
    release();
    await navigation.getByRole('link', { name: 'You' }).click();
    await expect(row(tab, 'First run')).toBeVisible();
  });
});
