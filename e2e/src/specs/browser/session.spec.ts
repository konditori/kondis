import type { LiveActivityDtoOutput } from '@kondis/sdk';
import type { BrowserContext, Page, Route } from '@playwright/test';
import { test as base, createRun, drawnCards, expect } from '../../browser/fixtures';
import { png } from '../../fixtures/png';

const origin = 'http://127.0.0.1:2396';
const headers = { origin };
const password = 'browser-test-password';

/**
A tab in a browser of its own, because these tests end its session. `page` stays the administrator's.
*/
const test = base.extend<{ tab: Page }>({
  tab: async ({ browser }, use) => {
    const context = await browser.newContext({ baseURL: origin, storageState: { cookies: [], origins: [] } });
    await use(await context.newPage());
    await context.close();
  },
});

/**
Signs the browser in as this person, who gets an account the first time.
*/
async function signIn(admin: Page, context: BrowserContext, name: 'Ada' | 'Bo') {
  const email = `${name.toLowerCase()}@example.com`;
  const created = await admin.request.post('/api/v1/users', {
    headers,
    data: { email, password, firstName: name, lastName: 'Session' },
  });
  expect([201, 409]).toContain(created.status());
  await context.clearCookies();
  const response = await context.request.post('/api/v1/auth/login', { headers, data: { email, password } });
  expect(response.ok(), await response.text()).toBe(true);
  const { accessToken } = (await response.json()) as { accessToken: string };
  await context.addCookies([{ name: 'kondis_session', value: accessToken, url: origin, httpOnly: true }]);
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator('html[data-hydrated]')).toBeAttached();
}

const follow = (page: Page, path: string) => page.locator(`aside a[href="${path}"]`).click();

/**
Follows a link and waits until the server has said whose session it is. Changing the session before that sends the page
to the login page, or shows it the next account too early.
*/
async function visit(page: Page, path: string) {
  const checked = page.waitForResponse('/api/v1/auth/me');
  await follow(page, path);
  await checked;
  await expect(page).toHaveURL(`${origin}${path}`);
}

test('opens the next page without loading the account first', async ({ page, tab }) => {
  await signIn(page, tab.context(), 'Ada');
  await open(tab, '/');
  const seen: string[] = [];
  tab.on('request', (request) => {
    seen.push(new URL(request.url()).pathname);
  });

  await follow(tab, '/you');
  await expect(tab.getByRole('heading', { name: 'Ada Session' })).toBeVisible();
  await expect.poll(() => seen.filter((path) => path.endsWith('/auth/me'))).toHaveLength(1);
  expect(seen.filter((path) => path.endsWith('__data.json'))).toEqual([]);

  // Searching stays on the page, so it asks nothing about the account.
  await tab.getByRole('link', { name: 'Home', exact: true }).click();
  await expect.poll(() => seen.filter((path) => path.endsWith('/auth/me'))).toHaveLength(2);
  await tab.locator('[data-search-toggle]').first().click();
  await tab.getByRole('textbox', { name: 'Search activities' }).fill('morning');
  await expect(tab).toHaveURL(`${origin}/?search=morning`);
  expect(seen.filter((path) => path.endsWith('/auth/me'))).toHaveLength(2);
});

for (const path of ['/you', '/best-efforts', '/people']) {
  test(`signs out on the way to ${path} when the session has ended`, async ({ page, tab }) => {
    await signIn(page, tab.context(), 'Ada');
    await open(tab, '/');
    const ended = await tab.context().request.post(`${origin}/api/v1/auth/logout`, { headers });
    expect(ended.status()).toBe(204);

    await follow(tab, path);
    await expect(tab).toHaveURL(`${origin}/login`);
    await expect(tab.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    await expect(tab.locator('aside')).toHaveCount(0);
    await expect(tab.getByText('Ada Session')).toHaveCount(0);
  });
}

test('leaves an ended session at once, also when the next page is slow @smoke', async ({ page, tab }) => {
  await signIn(page, tab.context(), 'Ada');
  await open(tab, '/');
  await tab.context().request.post(`${origin}/api/v1/auth/logout`, { headers });
  const slow = Promise.withResolvers<void>();
  const asked = tab.waitForRequest(/\/best-efforts\/__data\.json/);
  await tab.route(/\/best-efforts\/__data\.json/, async (route) => {
    await slow.promise;
    await route.abort();
  });

  await follow(tab, '/best-efforts');
  await asked;
  await expect(tab).toHaveURL(`${origin}/login`);
  await expect(tab.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  slow.resolve();
});

test('keeps nothing of an ended session on screen', async ({ page, tab }) => {
  await signIn(page, tab.context(), 'Ada');
  await open(tab, '/');
  await tab.context().request.post(`${origin}/api/v1/auth/logout`, { headers });
  const slow = Promise.withResolvers<void>();
  await tab.route(/\/login\/__data\.json/, async (route) => {
    await slow.promise;
    await route.continue();
  });
  const asked = tab.waitForRequest(/\/login\/__data\.json/);
  await follow(tab, '/you');
  await asked;
  await expect(tab.locator('aside')).toHaveCount(0);
  await expect(tab.locator('main')).toHaveCount(0);
  slow.resolve();
  await expect(tab.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();

  const back = tab.waitForResponse(/__data\.json/);
  await tab.goBack();
  await back;
  await expect(tab.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(tab.locator('aside')).toHaveCount(0);
});

test('signs out on the way back when another tab signed out @smoke', async ({ page, tab }) => {
  await signIn(page, tab.context(), 'Ada');
  await open(tab, '/');
  await visit(tab, '/people');

  const other = await tab.context().newPage();
  await open(other, '/');
  await other.getByRole('button', { name: 'Open account menu' }).click();
  await other.getByRole('menuitem', { name: 'Log out' }).click();
  await expect(other).toHaveURL(`${origin}/login`);

  await tab.goBack();
  await expect(tab).toHaveURL(`${origin}/login`);
  await expect(tab.locator('aside')).toHaveCount(0);
});

for (const next of ['Bo', undefined] as const) {
  test(`gives no waiting file to ${next ? 'someone else who signed in' : 'a session that ended'} @smoke`, async ({
    page,
    tab,
  }) => {
    await signIn(page, tab.context(), 'Ada');
    // The first four never reach the server, and end when the test says so. The other two go to the server.
    const sent: Route[] = [];
    await tab.route('**/api/v1/upload/activity', async (route) => {
      if (sent.length < 4) {
        sent.push(route);
      } else {
        await route.continue();
      }
    });
    const answers: number[] = [];
    tab.on('response', (response) => {
      if (response.url().endsWith('/upload/activity')) {
        answers.push(response.status());
      }
    });
    await open(tab, '/upload');
    await tab.locator('input[type=file]').setInputFiles(
      Array.from({ length: 6 }, (_, index) => ({
        name: `${index}.gpx`,
        mimeType: 'application/gpx+xml',
        buffer: Buffer.from(`<gpx>${index}`),
      })),
    );
    await expect.poll(() => sent.length).toBe(4);
    await expect(tab.getByText('Queued', { exact: true })).toHaveCount(2);

    // No page is opened, so nothing in the browser tells this tab about it.
    await (next
      ? signIn(page, tab.context(), next)
      : tab.context().request.post(`${origin}/api/v1/auth/logout`, { headers }));
    await Promise.all(sent.map((route) => route.abort()));
    await expect.poll(() => answers).toEqual(next ? [409, 409] : [401, 401]);
    await (next
      ? expect(tab.getByText('0 uploaded; 6 failed.')).toBeVisible()
      : expect(tab).toHaveURL(`${origin}/login`));
  });
}

for (const next of ['Bo', undefined] as const) {
  test(`stops sending photos for ${next ? 'someone else who signed in' : 'a session that ended'}`, async ({
    page,
    tab,
  }) => {
    await signIn(page, tab.context(), 'Ada');
    const activity = await createRun(tab, 'Run with photos', Date.now());
    // The first photo never reaches the server. Its next try does, with the other session.
    const sent: Route[] = [];
    await tab.route('**/api/v1/activities/*/images?*', async (route) => {
      if (route.request().method() === 'POST') {
        sent.push(route);
      }
      if (route !== sent[0]) {
        await route.fallback();
      }
    });
    await open(tab, `/activities/${activity.id}`);
    await tab.locator('input[type=file][multiple]').setInputFiles(
      Array.from({ length: 3 }, (_, index) => ({
        name: `${index}.png`,
        mimeType: 'image/png',
        buffer: png(index),
      })),
    );
    await expect.poll(() => sent.length).toBe(1);
    await (next
      ? signIn(page, tab.context(), next)
      : tab.context().request.post(`${origin}/api/v1/auth/logout`, { headers }));
    await sent[0].abort();

    await expect(tab.getByText('Could not upload 0.png, 1.png, 2.png.')).toBeVisible();
    await expect(tab.getByRole('button', { name: 'Try again', exact: true })).toBeHidden();
    expect(sent).toHaveLength(2);

    await follow(tab, '/you');
    await (next
      ? expect(tab.getByRole('heading', { name: `${next} Session` })).toBeVisible()
      : expect(tab).toHaveURL(`${origin}/login`));
    await expect(tab.getByText('Could not upload')).toHaveCount(0);
  });
}

test('shows the new account when another tab signed in as someone else @smoke', async ({ page, tab }) => {
  await signIn(page, tab.context(), 'Ada');
  await open(tab, '/you');
  await expect(tab.getByRole('heading', { name: 'Ada Session' })).toBeVisible();
  await visit(tab, '/people');
  await signIn(page, tab.context(), 'Bo');

  await follow(tab, '/you');
  await expect(tab.getByRole('heading', { name: 'Bo Session' })).toBeVisible();
  await expect(tab.getByText('Ada Session')).toHaveCount(0);
});

for (const next of ['Bo', undefined] as const) {
  test(`does not draw the last feed again after another tab signed ${next ? 'in as someone else' : 'out'}`, async ({
    page,
    tab,
  }) => {
    await signIn(page, tab.context(), 'Ada');
    await createRun(tab.context(), 'Run of Ada', Date.now());
    await open(tab, '/');
    await expect(tab.locator('.activity-card').first()).toContainText('Run of Ada');
    await visit(tab, '/people');

    await tab.context().clearCookies();
    if (next) {
      await signIn(page, tab.context(), next);
    }
    await open(await tab.context().newPage(), '/');
    const drawn = await drawnCards(tab);
    await tab.locator('aside a[href="/"]').first().click();
    await expect(tab).toHaveURL(next ? `${origin}/` : `${origin}/login`);
    await tab.waitForTimeout(500);
    expect(drawn).toEqual([]);
  });
}

test('does not add the feed that someone else scrolled to that of the next account', async ({ page, tab }) => {
  await signIn(page, tab.context(), 'Ada');
  const runs = Array.from({ length: 45 }, (_, index) => index);
  await Promise.all(runs.map((run) => createRun(tab.context(), `Run of Ada ${run}`, Date.now() - run * 60_000)));
  await open(tab, '/');
  const cards = tab.locator('.activity-card');
  await expect(async () => {
    await tab.evaluate(() => scrollTo(0, document.body.scrollHeight));
    expect(await cards.count()).toBeGreaterThan(20);
  }).toPass();
  await visit(tab, '/people');

  await signIn(page, tab.context(), 'Bo');
  await Promise.all(runs.map((run) => createRun(tab.context(), `Run of Bo ${run}`, Date.now() - run * 60_000)));
  await tab.reload();
  await expect(tab.locator('html[data-hydrated]')).toBeAttached();
  await tab.goBack();
  await expect(cards.filter({ hasText: 'Run of Bo' }).first()).toBeAttached();
  await tab.waitForTimeout(500);
  await expect(cards.filter({ hasText: 'Run of Ada' })).toHaveCount(0);
});

test('refuses an admin page to an account that is no admin', async ({ page, tab, authState }) => {
  await tab.context().addCookies(authState.cookies);
  await open(tab, '/admin');
  await expect(tab.getByRole('heading', { name: 'Administration' })).toBeVisible();

  await signIn(page, tab.context(), 'Bo');
  const lists: number[] = [];
  tab.on('response', (response) => {
    if (response.url().includes('/admin/users')) {
      lists.push(response.status());
    }
  });
  await tab.getByRole('link', { name: 'Users' }).click();
  await expect(tab).toHaveURL(`${origin}/`);
  await expect(tab.getByRole('heading', { name: 'Users' })).toHaveCount(0);
  expect(lists.length).toBeGreaterThan(0);
});

test('loads the account again when its role has changed', async ({ page, tab }) => {
  await signIn(page, tab.context(), 'Ada');
  await open(tab, '/');
  await tab.route('/api/v1/auth/me', async (route) => {
    const response = await route.fetch();
    const account = (await response.json()) as object;
    await route.fulfill({ response, json: { ...account, role: 'admin' } });
  });
  const reload = tab.waitForRequest((request) => request.url().includes('/people/__data.json'));
  await follow(tab, '/people');
  await reload;
  await expect(tab).toHaveURL(`${origin}/people`);
});

test('stays signed in while the server restarts', async ({ page, tab }) => {
  await signIn(page, tab.context(), 'Ada');
  await open(tab, '/people');
  await tab.route('/api/v1/auth/me', (route) => route.fulfill({ status: 502 }));
  await follow(tab, '/you');
  await expect(tab.getByRole('heading', { name: 'Ada Session' })).toBeVisible();
  await tab.unroute('/api/v1/auth/me');
  await tab.route('/api/v1/auth/me', (route) => route.abort());
  await follow(tab, '/people');
  await tab.waitForTimeout(500);
  await expect(tab).toHaveURL(`${origin}/people`);
  await expect(tab.locator('aside')).toBeVisible();
});

test('keeps a shared recording apart from the app', async ({ page, tab }) => {
  const created = await page.request.post('/api/v1/live-activities', {
    headers,
    data: { clientSessionId: crypto.randomUUID(), sport: 'run', startedAt: new Date().toISOString() },
  });
  const { id } = (await created.json()) as LiveActivityDtoOutput;
  const share = await page.request.post(`/api/v1/live-activities/${id}/share`, { headers });
  const { token } = (await share.json()) as { token: string };
  try {
    // Signed in: the way home has the app around it, and the way back has not.
    await open(page, `/live/${token}`);
    await expect(page.locator('aside')).toHaveCount(0);
    await page.locator('a[href="/"]').first().click();
    await expect(page).toHaveURL(`${origin}/`);
    await expect(page.locator('aside')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/live/${token}`);
    await expect(page.locator('aside')).toHaveCount(0);

    // Not signed in: the recording is there, and the app is not.
    await open(tab, `/live/${token}`);
    await expect(tab.getByRole('heading', { name: 'Run in progress' })).toBeVisible();
    await tab.locator('a[href="/"]').first().click();
    await expect(tab).toHaveURL(`${origin}/login`);
    await expect(tab.locator('aside')).toHaveCount(0);
    await tab.goBack();
    await expect(tab.getByRole('heading', { name: 'Run in progress' })).toBeVisible();
    await expect(tab.locator('aside')).toHaveCount(0);
  } finally {
    await page.request.delete(`/api/v1/live-activities/${id}`, { headers });
  }
});
