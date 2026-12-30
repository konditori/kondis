import type { Browser, BrowserContext, Page } from '@playwright/test';
import { createServer, request as send } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRun, expect, test } from '../../browser/fixtures';

const origin = 'http://127.0.0.1:2396';
const isScript = (url: string) => new URL(url).pathname.startsWith('/_app/immutable/') && url.endsWith('.js');
const cards = (page: Page) => page.locator('.activity-card a[href^="/activities/"]');
const isPhoto = (url: URL) => /\/activity-images\/.*\/preview/.test(url.pathname);

/**
The scripts that opening an activity adds to those of the feed.
*/
async function activityScripts(browser: Browser, storageState: Awaited<ReturnType<BrowserContext['storageState']>>) {
  // It preloads nothing by itself, so the scripts of the feed are the ones before the click.
  const context = await savingData(browser, storageState);
  const page = await context.newPage();
  const scripts: string[] = [];
  page.on('request', (request) => {
    if (isScript(request.url())) {
      scripts.push(request.url());
    }
  });
  await page.goto('/');
  // The feed gets its last script just before it hydrates.
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  await page.waitForLoadState('networkidle');
  const feed = new Set(scripts.splice(0));
  await cards(page).first().click();
  await expect(page).toHaveURL(/\/activities\//);
  await page.waitForLoadState('networkidle');
  await context.close();
  const added = scripts.filter((url) => !feed.has(url));
  expect(added.length).toBeGreaterThan(5);
  return added;
}

async function savingData(
  browser: Browser,
  storageState: Awaited<ReturnType<BrowserContext['storageState']>>,
  baseURL = origin,
) {
  const context = await browser.newContext({ baseURL, storageState });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { value: { saveData: true } });
  });
  return context;
}

/**
Which of `scripts` the page asks for from now on, and how many whole documents it loads.
*/
function watch(page: Page, scripts: string[]) {
  const asked = new Set<string>();
  const documents: string[] = [];
  page.on('request', (request) => {
    if (scripts.includes(request.url())) {
      asked.add(request.url());
    }
    if (request.isNavigationRequest()) {
      documents.push(new URL(request.url()).pathname);
    }
  });
  return { asked, documents };
}

test.beforeEach(({ page }) => createRun(page, 'Preloaded run', Date.now()));

async function openRun(page: Page) {
  await cards(page).first().click();
  await expect(page).toHaveURL(/\/activities\//);
  // A new document shows the heading before it has its scripts, and an error after that when it cannot get them.
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  await expect(page.getByRole('heading', { name: 'Preloaded run', level: 1 })).toBeVisible();
}

test('has the scripts of an activity before the first one is opened', async ({ page, browser, authState }) => {
  const scripts = await activityScripts(browser, authState);
  const { asked, documents } = watch(page, scripts);
  const data: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('__data.json')) {
      data.push(request.url());
    }
  });

  await page.goto('/');
  await expect.poll(() => asked.size).toBe(scripts.length);
  await page.waitForLoadState('networkidle');
  // The activities themselves wait for the press.
  expect(data).toEqual([]);

  asked.clear();
  await openRun(page);
  expect([...asked]).toEqual([]);
  expect(documents).toEqual(['/']);
});

test('preloads no scripts to save data or for someone who is not signed in', async ({ page, browser, authState }) => {
  const scripts = await activityScripts(browser, authState);
  const saving = await savingData(browser, authState);
  const visitor = await browser.newContext({ baseURL: origin, storageState: { cookies: [], origins: [] } });
  const others = await Promise.all([saving, visitor].map((context) => context.newPage()));
  const asked = others.map((other) => watch(other, scripts).asked);
  await others[0].goto('/');
  await others[1].goto('/login');
  for (const other of others) {
    await other.waitForLoadState('load');
  }

  // By the time that a page opened after them has preloaded everything, they would have too.
  const own = watch(page, scripts);
  await page.goto('/');
  await expect.poll(() => own.asked.size).toBe(scripts.length);
  await page.waitForTimeout(1000);
  expect(asked.map((urls) => urls.size)).toEqual([0, 0]);
  await Promise.all([saving.close(), visitor.close()]);
});

test('lets the photos of the feed go before the scripts of an activity', async ({ page, browser, authState }) => {
  const scripts = await activityScripts(browser, authState);
  const { asked } = watch(page, scripts);
  const send = Promise.withResolvers<void>();
  // A photo in the first card, which takes its time.
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const photo = document.createElement('img');
      photo.src = '/api/v1/activity-images/slow/preview';
      photo.style.cssText = 'position:fixed;top:0;width:10px;height:10px';
      document.documentElement.append(photo);
    });
  });
  await page.route(isPhoto, async (route) => {
    await send.promise;
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
  });

  await page.goto('/', { waitUntil: 'commit' });
  await page.waitForTimeout(3000);
  expect(asked.size).toBe(0);
  send.resolve();
  await expect.poll(() => asked.size).toBe(scripts.length);
});

/**
The app behind a proxy that can lose `scripts` for a while. Playwright turns off the cache of a page that it answers for
with `route`, and the cache is what this is about.
*/
async function proxy(scripts: string[]) {
  const paths = new Set(scripts.map((url) => new URL(url).pathname));
  const answers: { script?: number | 'drop' } = {};
  const server = createServer((incoming, outgoing) => {
    if (answers.script && paths.has(incoming.url!)) {
      if (answers.script === 'drop') {
        incoming.socket.destroy();
      } else {
        outgoing.writeHead(answers.script).end();
      }
      return;
    }
    const headers = { ...incoming.headers, host: new URL(origin).host, ...(incoming.headers.origin && { origin }) };
    const upstream = send(origin + incoming.url, { method: incoming.method, headers }, (response) => {
      outgoing.writeHead(response.statusCode!, response.headers);
      response.pipe(outgoing);
    });
    upstream.on('error', () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { answers, close, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

for (const [when, answer] of [
  ['the connection drops', 'drop'],
  ['the server restarts', 503],
  ['a new release has removed them', 404],
] as const) {
  test(`opens an activity when ${when} while its scripts are preloaded @smoke`, async ({ browser, authState }) => {
    const scripts = await activityScripts(browser, authState);
    const { answers, close, origin: baseURL } = await proxy(scripts);
    // SvelteKit reports an error for the click below, which the page of the fixture does not allow.
    const context = await browser.newContext({ baseURL, storageState: authState });
    const page = await context.newPage();
    const { asked, documents } = watch(
      page,
      scripts.map((url) => baseURL + new URL(url).pathname),
    );
    const errors: string[] = [];
    page.on('pageerror', (error) => {
      errors.push(error.message);
    });
    answers.script = answer;
    await page.goto('/');
    await expect.poll(() => asked.size).toBeGreaterThan(0);
    await page.waitForTimeout(1000);

    // The feed stays as it is, without an error or a reload.
    expect(errors).toEqual([]);
    expect(documents).toEqual(['/']);
    await expect(cards(page).first()).toBeVisible();
    answers.script = undefined;
    // Browsers do not ask for a script again that they could not get. The activity then opens as a new document.
    await openRun(page);
    await context.close();
    close();
  });
}

test('opens an activity after its scripts were lost while it was opened @smoke', async ({ browser, authState }) => {
  const scripts = await activityScripts(browser, authState);
  const { answers, close, origin: baseURL } = await proxy(scripts);
  const context = await savingData(browser, authState, baseURL);
  const page = await context.newPage();
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  answers.script = 503;
  await cards(page).first().click();
  await expect(page.getByText('Error 500')).toBeVisible();
  answers.script = undefined;
  await page.getByRole('link', { name: 'Return to activities' }).click();
  await openRun(page);
  await context.close();
  close();
});

test('opens an activity that is clicked while its scripts are still on the way', async ({
  page,
  browser,
  authState,
}) => {
  const scripts = await activityScripts(browser, authState);
  const { asked, documents } = watch(page, scripts);
  const send = Promise.withResolvers<void>();
  await page.route(
    (url) => scripts.includes(url.href),
    async (route) => {
      await send.promise;
      await route.continue();
    },
  );
  await page.goto('/');
  await expect.poll(() => asked.size).toBeGreaterThan(0);
  await cards(page).first().click();
  await expect(cards(page).first()).toBeVisible();
  send.resolve();
  await expect(page.getByRole('heading', { name: 'Preloaded run', level: 1 })).toBeVisible();
  expect(documents).toEqual(['/']);
});
