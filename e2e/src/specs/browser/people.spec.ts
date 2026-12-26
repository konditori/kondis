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
