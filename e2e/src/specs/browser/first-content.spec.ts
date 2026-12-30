import type { Browser, BrowserContext, BrowserContextOptions, Page } from '@playwright/test';
import { test as base, expect } from '../../browser/fixtures';

const origin = 'http://127.0.0.1:2396';
const headers = { origin };

type Account = { id: string; name: string; context: BrowserContext };

const signIn = async (browser: Browser, token: string, options: BrowserContextOptions = {}) => {
  const context = await browser.newContext({
    baseURL: origin,
    storageState: { cookies: [], origins: [] },
    ...options,
  });
  await context.addCookies([{ name: 'kondis_session', value: token, url: origin }]);
  return context;
};

async function account(browser: Browser, firstName: string): Promise<Account> {
  const lastName = crypto.randomUUID().slice(0, 8);
  const context = await signIn(browser, '');
  const response = await context.request.post('/api/v1/auth/register', {
    headers,
    data: {
      email: `first-content-${crypto.randomUUID()}@example.com`,
      password: 'first-content-password',
      firstName,
      lastName,
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { accessToken, user } = (await response.json()) as { accessToken: string; user: { id: string } };
  await context.addCookies([{ name: 'kondis_session', value: accessToken, url: origin }]);
  return { id: user.id, name: `${firstName} ${lastName}`, context };
}

/**
Olle has a follow request from Vera, which is one unread notification.
*/
const test = base.extend<{ olle: Account; vera: Account }>({
  olle: async ({ browser }, use) => {
    const olle = await account(browser, 'Olle');
    await use(olle);
    await olle.context.close();
  },
  vera: async ({ browser, olle }, use) => {
    const vera = await account(browser, 'Vera');
    const asked = await vera.context.request.post(`/api/v1/people/${olle.id}/follow-request`, { headers });
    expect(asked.ok(), await asked.text()).toBe(true);
    await use(vera);
    await vera.context.close();
  },
});

const unread = async ({ context }: Account) => {
  const response = await context.request.get('/api/v1/notifications');
  const { unreadCount } = (await response.json()) as { unreadCount: number };
  return unreadCount;
};

const hydrated = (page: Page) => expect(page.locator('html[data-hydrated]')).toBeAttached();

/**
Opens new documents until one has the content in its HTML. A server that is busy sends one without it after a moment.
*/
async function openWithContent(page: Page, path: string, content: string) {
  let asked: string[] = [];
  page.on('request', (request) => {
    const { pathname, searchParams } = new URL(request.url());
    // The top bar asks for 21 notifications of its own.
    if (/^\/api\/v1\/(people|notifications)$/.test(pathname) && searchParams.get('limit') !== '21') {
      asked.push(pathname);
    }
  });
  await expect(async () => {
    asked = [];
    const response = await page.goto(path);
    expect(response!.headers()['cache-control']).toContain('no-store');
    expect(await response!.text()).toContain(`${content}</`);
  }).toPass();
  return () => asked;
}

test('@smoke has its content before its scripts run, and does not ask for it again', async ({
  browser,
  olle,
  vera,
}) => {
  const pages = [
    { who: vera, path: '/people', content: olle.name },
    { who: olle, path: '/notifications', content: `${vera.name} sent you a follow request.` },
  ];
  for (const { who, path, content } of pages) {
    const cookies = await who.context.cookies();
    const still = await signIn(browser, cookies.find(({ name }) => name === 'kondis_session')!.value, {
      javaScriptEnabled: false,
    });
    const page = await still.newPage();
    await openWithContent(page, path, content);
    await expect(page.getByRole('main').getByText(content)).toBeVisible();
    await still.close();
  }
  // Only reading: nobody has opened the list.
  expect(await unread(olle)).toBe(1);

  for (const { who, path, content } of pages) {
    const page = await who.context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => {
      errors.push(error.message);
    });
    const asked = await openWithContent(page, path, content);
    await hydrated(page);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('main').getByText(content)).toBeVisible();
    expect(asked()).toEqual([]);
    expect(errors).toEqual([]);
  }
  await expect.poll(() => unread(olle)).toBe(0);
});

test('shows the notifications before they are marked as read, and also when that fails', async ({ olle, vera }) => {
  const page = await olle.context.newPage();
  const held = Promise.withResolvers<void>();
  await page.route('**/api/v1/notifications/read', async (route) => {
    await held.promise;
    await route.fulfill({ status: 503 });
  });
  // From another page, where the browser asks for the list.
  await page.goto('/people');
  await hydrated(page);
  const marked = page.waitForRequest('**/api/v1/notifications/read');
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/notifications';
    link.textContent = 'To the list';
    document.querySelector('main')!.prepend(link);
  });
  await page.getByRole('link', { name: 'To the list' }).click();
  await marked;
  const text = page.getByRole('main').getByText(`${vera.name} sent you a follow request.`);
  await expect(text).toBeVisible();
  const answered = page.waitForResponse('**/api/v1/notifications/read');
  held.resolve();
  await answered;
  await expect(text).toBeVisible();
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
});

test('leads to the login page when the session has ended', async ({ browser }) => {
  const context = await signIn(browser, 'ended');
  const page = await context.newPage();
  for (const path of ['/people', '/notifications']) {
    await page.goto(path);
    await expect(page).toHaveURL(`${origin}/login`);
  }
  await context.close();
});

test('a click in the app opens the page before its answer is there', async ({ olle, vera }) => {
  const page = await vera.context.newPage();
  await page.goto('/you');
  await hydrated(page);
  const held = Promise.withResolvers<void>();
  await page.route('**/api/v1/people?query=', async (route) => {
    await held.promise;
    await route.continue();
  });
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'People' }).click();
  await expect(page).toHaveURL(`${origin}/people`);
  await expect(page.getByRole('heading', { name: 'People' })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
  held.resolve();
  await expect(page.getByRole('article').filter({ hasText: olle.name })).toBeVisible();
});

test('goes back to the same place among the people it came with', async ({ olle, vera }) => {
  const page = await vera.context.newPage();
  // So low that a few people are enough to scroll.
  await page.setViewportSize({ width: 1280, height: 200 });
  await openWithContent(page, '/people', olle.name);
  await hydrated(page);
  await page.waitForLoadState('networkidle');
  const scrollTop = () => page.evaluate(() => Math.round(scrollY));
  await page.evaluate(() => scrollTo({ top: 120, behavior: 'instant' }));
  const place = await scrollTop();
  expect(place).toBeGreaterThan(50);

  await page.reload();
  await hydrated(page);
  await page.waitForTimeout(500);
  expect(await scrollTop()).toBe(place);

  // From another place than before the reload, someone opened from the list, and back.
  await page.evaluate(() => scrollTo({ top: 60, behavior: 'instant' }));
  const next = await scrollTop();
  expect(next).toBeLessThan(place);
  await page.getByRole('link', { name: olle.name }).evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(`${origin}/people/${olle.id}`);
  await page.goBack();
  await expect(page).toHaveURL(`${origin}/people`);
  await expect(page.getByRole('link', { name: olle.name })).toBeAttached();
  await expect.poll(scrollTop).toBe(next);
});
