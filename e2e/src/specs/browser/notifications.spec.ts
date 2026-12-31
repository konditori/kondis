import type { APIRequestContext, Page } from '@playwright/test';
import { expect, headers, register, signIn, test } from '../../browser/fixtures';

const isList = (url: URL | string) => new URL(url).pathname === '/api/v1/notifications';

// These tests register accounts of their own. The list of the shared account depends on the tests that ran before, and a
// follow request left there would show up in others.
test.use({ storageState: { cookies: [], origins: [] } });

test.beforeEach(async ({ context, request }) => {
  await signIn(context, await register(request, 'Olga', 'Notified'));
});

/**
Lets a new person, Fia, ask to follow the one on the page.
*/
async function askToFollow(page: Page, request: APIRequestContext) {
  const me = await page.request.get('/api/v1/auth/me');
  const { id } = (await me.json()) as { id: string };
  const token = await register(request, 'Fia', 'Notified');
  const asked = await request.post(`/api/v1/people/${id}/follow-request`, {
    headers: { ...headers, authorization: `Bearer ${token}` },
  });
  expect(asked.ok(), await asked.text()).toBe(true);
}

/**
Opens a page and counts the finished requests for notifications from then on.
*/
async function openPage(page: Page) {
  let loads = 0;
  page.on('requestfinished', (request) => {
    if (isList(request.url())) {
      loads++;
    }
  });
  await page.goto('/people');
  // The page loads its notifications when its scripts run, and again when its events connection is open. A click before
  // the first is lost, and an event before the second may be missed.
  await expect.poll(() => loads).toBeGreaterThanOrEqual(2);
  const before = loads;
  return () => loads - before;
}

/**
Waits for the expected number of requests, and then a second more for any that should not come.
*/
async function expectLoads(page: Page, loads: () => number, expected: number) {
  await expect.poll(loads).toBeGreaterThanOrEqual(expected);
  await page.waitForTimeout(1000);
  expect(loads()).toBe(expected);
}

test('loads the notifications once per opening and once per event', async ({ page, request }) => {
  const loads = await openPage(page);
  const bell = page.getByRole('button', { name: 'Open notifications' });
  const empty = page.getByText('No notifications yet.');

  await bell.click();
  await expect(empty).toBeVisible();
  await expectLoads(page, loads, 1);

  await page.keyboard.press('Escape');
  await expect(empty).toBeHidden();
  await bell.click();
  await expect(empty).toBeVisible();
  await expectLoads(page, loads, 2);

  await askToFollow(page, request);
  await expect(page.getByText('Fia Notified sent you a follow request.')).toBeVisible();
  await expectLoads(page, loads, 3);
});

test('does not call a list that failed to load empty', async ({ page }) => {
  await page.route(isList, (route) => route.fulfill({ status: 503, json: { message: 'unavailable' } }));
  await openPage(page);
  const bell = page.getByRole('button', { name: 'Open notifications' });
  const failed = page.getByText('Something went wrong. Please try again.');
  const empty = page.getByText('No notifications yet.');

  await bell.click();
  await expect(failed).toBeVisible();
  await expect(empty).toBeHidden();

  // Opening it again loads the list, which is empty for a new account.
  await page.keyboard.press('Escape');
  await expect(failed).toBeHidden();
  await page.unroute(isList);
  await bell.click();
  await expect(empty).toBeVisible();
  await expect(failed).toBeHidden();
});

test('shows all notifications and keeps the badge when they cannot be marked as read', async ({ page, request }) => {
  await askToFollow(page, request);
  await page.route('**/api/v1/notifications/read', (route) =>
    route.fulfill({ status: 503, json: { message: 'unavailable' } }),
  );
  await openPage(page);
  const bell = page.getByRole('button', { name: 'Open notifications' });

  await bell.click();
  await page.getByRole('link', { name: 'View all' }).click();
  await expect(page).toHaveURL('/notifications');
  await expect(page.getByRole('main').getByText('Fia Notified sent you a follow request.')).toBeVisible();
  await expect(bell).toHaveText('1');
});
