import type { Page } from '@playwright/test';
import { test as base, expect } from '../../browser/fixtures';

const origin = 'http://127.0.0.1:2396';

/**
Signs in to an account of its own, and adds an Anna and a Bertil with the same last name, which other tests do not find.
*/
const test = base.extend<{ lastName: string }>({
  storageState: { cookies: [], origins: [] },
  lastName: async ({ context, playwright }, use) => {
    const lastName = `Sought${crypto.randomUUID().slice(0, 8)}`;
    for (const firstName of ['Viewer', 'Anna', 'Bertil']) {
      const request = await playwright.request.newContext({ baseURL: origin });
      const response = await request.post('/api/v1/auth/register', {
        headers: { origin },
        data: {
          email: `people-${crypto.randomUUID()}@example.com`,
          password: 'people-test-password',
          firstName,
          lastName,
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      if (firstName === 'Viewer') {
        const { accessToken } = (await response.json()) as { accessToken: string };
        await context.addCookies([{ name: 'kondis_session', value: accessToken, url: origin }]);
      }
      await request.dispose();
    }
    await use(lastName);
  },
});

const isSearch = (url: URL) => url.pathname === '/api/v1/people';
const nameIn = (url: string) => new URL(url).searchParams.get('query') ?? '';

/**
Opens the page, and collects the names it searches for from then on.
*/
async function openPeople(page: Page) {
  await page.goto('/people');
  await expect(page.getByRole('article').first()).toBeVisible();
  const names: string[] = [];
  page.on('request', (request) => {
    if (isSearch(new URL(request.url()))) {
      names.push(nameIn(request.url()));
    }
  });
  return names;
}

const field = (page: Page) => page.getByRole('textbox', { name: 'Search people' });

test('searches for a typed name, not for every letter of it', async ({ page, lastName }) => {
  const names = await openPeople(page);

  await field(page).pressSequentially(`Anna ${lastName}`, { delay: 10 });
  await expect(page.getByRole('article')).toHaveText([new RegExp(`Anna ${lastName}`)]);
  expect(names.at(-1)).toBe(`Anna ${lastName}`);
  // One, or a few when the letters came slowly.
  expect(names.length).toBeLessThan(5);
});

test('searches at once, and once, when the search is submitted', async ({ page, lastName }) => {
  const names = await openPeople(page);

  // Both in the page: a slow machine would search for the typed name before it presses the key.
  await field(page).evaluate(async (element, name) => {
    const input = element as HTMLInputElement;
    input.value = name;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    input.form!.requestSubmit();
  }, `Anna ${lastName}`);
  await expect(page.getByRole('article')).toHaveText([new RegExp(`Anna ${lastName}`)]);
  await page.waitForTimeout(500);
  expect(names).toEqual([`Anna ${lastName}`]);
});

test('does not replace the people found with a late answer to an earlier search', async ({ page, lastName }) => {
  await openPeople(page);
  const late = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  await page.route(isSearch, async (route) => {
    if (!nameIn(route.request().url()).startsWith('Anna')) {
      return route.continue();
    }
    await late.promise;
    try {
      await route.continue();
    } catch {
      // The page has given the request up.
    }
    answered.resolve();
  });

  const first = page.waitForRequest((request) => nameIn(request.url()).startsWith('Anna'));
  await field(page).fill(`Anna ${lastName}`);
  await first;
  await field(page).fill(`Bertil ${lastName}`);
  const found = page.getByRole('article');
  await expect(found).toHaveText([new RegExp(`Bertil ${lastName}`)]);

  late.resolve();
  await answered.promise;
  await page.waitForTimeout(1000);
  await expect(found).toHaveText([new RegExp(`Bertil ${lastName}`)]);
  await expect(page.getByText('Could not load people')).toBeHidden();
});

/**
Answers searches with people of its own, more than fit on the screen, named after the search.
*/
async function manyPeople(page: Page, count = () => 40) {
  const names: string[] = [];
  await page.route(isSearch, (route) => {
    const name = nameIn(route.request().url());
    names.push(name);
    return route.fulfill({
      json: Array.from({ length: count() }, (_, index) => ({
        user: {
          id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          firstName: name || 'Anyone',
          lastName: String(index),
          avatarUrl: null, // eslint-disable-line unicorn/no-null -- As the API sends it.
        },
        relation: { following: false, outgoingRequest: false, blockedViewer: false, blockedByViewer: false },
      })),
    });
  });
  return names;
}

const scrollTop = (page: Page) => page.evaluate(() => Math.round(scrollY));

/**
Searches for a name, scrolls, and opens someone who is on the screen. Resolves to the place in the list.
*/
async function openSomeone(page: Page, name: string) {
  await field(page).fill(name);
  await expect(page.getByRole('link', { name: `${name} 0`, exact: true })).toBeVisible();
  await page.evaluate(() => scrollTo({ top: 1000, behavior: 'instant' }));
  const place = await scrollTop(page);
  expect(place).toBeGreaterThan(500);
  // In the page, as Playwright could scroll to the link first.
  await page.getByRole('link', { name: `${name} 20`, exact: true }).evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(/\/people\/./);
  await expect(field(page)).toBeHidden();
  return place;
}

test('goes back to the same search and place @smoke', async ({ page, lastName }) => {
  await manyPeople(page);
  await page.goto('/people');
  const place = await openSomeone(page, lastName);

  await page.goBack();
  await expect(field(page)).toHaveValue(lastName);
  await expect.poll(() => scrollTop(page)).toBe(place);

  // Leaves again, and comes back over two pages.
  await page.getByRole('link', { name: `${lastName} 21`, exact: true }).evaluate((link: HTMLElement) => link.click());
  await expect(field(page)).toBeHidden();
  await page
    .getByRole('navigation', { name: 'Primary navigation' })
    .getByRole('link', { name: 'Best efforts' })
    .click();
  await expect(page).toHaveURL(/\/best-efforts/);
  await page.goBack();
  await expect(page).toHaveURL(/\/people\/./);
  await page.goBack();
  await expect(field(page)).toHaveValue(lastName);
  await expect.poll(() => scrollTop(page)).toBe(place);

  await page.reload();
  await expect(field(page)).toHaveValue(lastName);
  await expect.poll(() => scrollTop(page)).toBe(place);
});

test('starts over when the page is opened from the menu', async ({ page, lastName }) => {
  await manyPeople(page);
  await page.goto('/people');
  await openSomeone(page, lastName);
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'People' }).click();
  await expect(page.getByRole('link', { name: 'Anyone 0', exact: true })).toBeVisible();
  await expect(field(page)).toHaveValue('');
  expect(await scrollTop(page)).toBe(0);
});

test('goes back to the end of a list that is shorter now', async ({ page, lastName }) => {
  const count = { now: 40 };
  await manyPeople(page, () => count.now);
  await page.goto('/people');
  const place = await openSomeone(page, lastName);

  count.now = 14;
  await page.goBack();
  await expect(page.getByRole('article')).toHaveCount(14);
  await expect.poll(() => page.evaluate(() => scrollY + innerHeight >= document.body.scrollHeight - 1)).toBe(true);
  expect(await scrollTop(page)).toBeLessThan(place);
});

test('keeps a new search at the top when the search from before was still loading', async ({ page, lastName }) => {
  await manyPeople(page);
  await page.goto('/people');
  await openSomeone(page, lastName);

  const late = Promise.withResolvers<void>();
  await page.route(isSearch, async (route) => {
    if (nameIn(route.request().url()) === lastName) {
      await late.promise;
    }
    await route.fallback();
  });
  const asked = page.waitForRequest((request) => nameIn(request.url()) === lastName);
  await page.goBack();
  await asked;
  await field(page).fill('Bertil');
  await expect(page.getByRole('link', { name: 'Bertil 0', exact: true })).toBeVisible();
  late.resolve();
  await page.waitForTimeout(500);
  await expect(page.getByRole('link', { name: 'Bertil 0', exact: true })).toBeVisible();
  expect(await scrollTop(page)).toBe(0);
});

test('stays at the place someone scrolls to before the list is back', async ({ page, lastName }) => {
  await manyPeople(page);
  await page.setViewportSize({ width: 1280, height: 200 });
  await page.goto('/people');
  await openSomeone(page, lastName);

  const late = Promise.withResolvers<void>();
  await page.route(isSearch, async (route) => {
    await late.promise;
    await route.fallback();
  });
  const asked = page.waitForRequest((request) => nameIn(request.url()) === lastName);
  await page.goBack();
  await asked;
  await expect(field(page)).toHaveValue(lastName);
  // The page is as tall as the window without the list, so make room to scroll in.
  await page.evaluate(() => {
    document.body.style.paddingBottom = '2000px';
    scrollTo({ top: 60, behavior: 'instant' });
  });
  const chosen = await scrollTop(page);
  expect(chosen).toBeGreaterThan(0);
  late.resolve();
  await expect(page.getByRole('article').first()).toBeAttached();
  await page.waitForTimeout(500);
  expect(await scrollTop(page)).toBe(chosen);
});

for (const how of ['a new document', 'another tab'] as const) {
  test(`shows nothing of the last account's search after ${how} signs in as someone else`, async ({
    page,
    lastName,
    playwright,
  }) => {
    const names = await manyPeople(page);
    await page.goto('/people');
    await openSomeone(page, lastName);

    const request = await playwright.request.newContext({ baseURL: origin });
    const registered = await request.post('/api/v1/auth/register', {
      headers: { origin },
      data: {
        email: `people-${crypto.randomUUID()}@example.com`,
        password: 'people-test-password',
        firstName: 'Next',
        lastName: 'Account',
      },
    });
    expect(registered.ok(), await registered.text()).toBe(true);
    const { accessToken } = (await registered.json()) as { accessToken: string };
    await request.dispose();
    await page.context().addCookies([{ name: 'kondis_session', value: accessToken, url: origin }]);

    if (how === 'a new document') {
      // Signing in loads one.
      await page.goto('/settings');
      names.length = 0;
      await page.goBack();
      await expect(page).toHaveURL(/\/people\/./);
      await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
    }
    await page.goBack();
    await expect(page).toHaveURL(/\/people$/);
    await expect(page.getByRole('link', { name: 'Anyone 0', exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(field(page)).toHaveValue('');
    await expect(page.getByText(lastName)).toHaveCount(0);
    if (how === 'a new document') {
      expect(names).not.toContain(lastName);
    }
  });
}
