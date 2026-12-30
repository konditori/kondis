import type { Page } from '@playwright/test';
import { test as base, expect } from '../../browser/fixtures';
import { png } from '../../fixtures/png';

const origin = 'http://127.0.0.1:2396';

/**
Signs in to an account of its own, without a profile picture.
*/
const test = base.extend<{ account: void }>({
  storageState: { cookies: [], origins: [] },
  account: [
    async ({ context, playwright }, use) => {
      const request = await playwright.request.newContext({ baseURL: origin });
      const response = await request.post('/api/v1/auth/register', {
        headers: { origin },
        data: {
          email: `settings-${crypto.randomUUID()}@example.com`,
          password: 'settings-test-password',
          firstName: 'Sam',
          lastName: 'Settings',
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      const { accessToken } = (await response.json()) as { accessToken: string };
      await context.addCookies([{ name: 'kondis_session', value: accessToken, url: origin }]);
      await request.dispose();
      await use();
    },
    { auto: true },
  ],
});

const choose = (page: Page, seed: number) =>
  page.getByLabel('Choose picture').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: png(seed) });

/**
Whether the profile picture in this part of the page is the one the server has now, whatever the browser has kept.
*/
const showsStored = (page: Page, part: 'main' | 'header') =>
  page.evaluate(async (part) => {
    const shown = document.querySelector<HTMLImageElement>(`${part} .user-avatar img`);
    if (!shown?.complete || !shown.naturalWidth) {
      return false;
    }
    const account = await fetch('/api/v1/auth/me');
    const { id } = (await account.json()) as { id: string };
    const stored = await fetch(`/api/v1/users/${id}/avatar`, { cache: 'no-store' });
    const wantedImage = new Image();
    wantedImage.src = URL.createObjectURL(await stored.blob());
    await wantedImage.decode();
    const [now, wanted] = [shown, wantedImage].map((image) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      canvas.getContext('2d')!.drawImage(image, 0, 0, 64, 64);
      return canvas.toDataURL();
    });
    return now === wanted;
  }, part);

const expectStored = async (page: Page) => {
  await expect.poll(() => showsStored(page, 'main'), { timeout: 5000 }).toBe(true);
  await expect.poll(() => showsStored(page, 'header'), { timeout: 5000 }).toBe(true);
};

test('shows a new profile picture at once, and after loading the page again', async ({ page }) => {
  await page.goto('/settings');
  for (const seed of [1, 2]) {
    await choose(page, seed);
    await expect(page.getByText('Choose picture')).toBeVisible();
    await expectStored(page);
    await page.reload();
    await expectStored(page);
  }
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.locator('.user-avatar').first()).toBeVisible();
  await expect(page.locator('.user-avatar img')).toHaveCount(0);
});

test('waits for a profile picture that the server still has to scale', async ({ page }) => {
  await page.goto('/settings');
  const account = await page.request.get('/api/v1/auth/me');
  const before = await account.text();
  let asked = 0;
  await page.route('**/api/v1/auth/me', (route) =>
    ++asked < 3 ? route.fulfill({ contentType: 'application/json', body: before }) : route.fallback(),
  );
  await choose(page, 1);
  await expect(page.locator('main .user-avatar img')).toBeVisible();
  await page.unrouteAll({ behavior: 'wait' });
  await expectStored(page);
});
