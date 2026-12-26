import type { Page } from '@playwright/test';
import { createRun, expect, test } from '../../browser/fixtures';

const add = (page: Page) => page.getByRole('button', { name: 'Add activity' });
const account = (page: Page) => page.getByRole('button', { name: 'Open account menu' });
const menu = (page: Page) => page.getByRole('menu');

/**
Opens the feed with one run on it, and resolves to the middle of the link to that run.
*/
async function openFeed(page: Page) {
  await createRun(page, 'Behind the menu', Date.now() - 60 * 60 * 1000);
  await page.goto('/');
  const box = await page.getByRole('link', { name: 'Behind the menu' }).first().boundingBox();
  if (!box) {
    throw new Error('The run is not on the feed');
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
Lists the elements of the page that get a press or a click from now on. The root element is not one: it gets the clicks
beside a menu.
*/
async function pressed(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(globalThis, { seen });
    for (const type of ['pointerdown', 'mousedown', 'click']) {
      addEventListener(
        type,
        ({ target }) => {
          if (target instanceof Element && target !== document.documentElement) {
            seen.push(`${type} on ${target.tagName}`);
          }
        },
        { capture: true },
      );
    }
  });
  return () => page.evaluate(() => (globalThis as unknown as { seen: string[] }).seen);
}

test('a click beside an open menu closes it and does not reach the page @smoke', async ({ page }) => {
  const run = await openFeed(page);
  for (const button of [add(page), account(page)]) {
    await button.click();
    await expect(menu(page)).toBeVisible();
    const seen = await pressed(page);
    await page.mouse.click(run.x, run.y);
    await expect(menu(page)).toBeHidden();
    expect(await seen()).toEqual([]);
    await expect(page).toHaveURL('/');
  }
  // The page is free again.
  await page.mouse.click(run.x, run.y);
  await expect(page).toHaveURL(/\/activities\//);
});

test('a click on the other menu button closes the open menu first', async ({ page }) => {
  await openFeed(page);
  const other = await account(page).boundingBox();
  await add(page).click();
  await expect(menu(page)).toBeVisible();
  await page.mouse.click(other!.x + other!.width / 2, other!.y + other!.height / 2);
  await expect(menu(page)).toBeHidden();
  await account(page).click();
  await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeVisible();
});

test('opening and closing a menu leaves the styles of the page alone @smoke', async ({ page }) => {
  await openFeed(page);
  // The lock on the body is inherited. If it gets past the page's own element, the browser restyles every element.
  const inherited = () =>
    page.evaluate(() => {
      const app = document.body.firstElementChild!;
      return {
        locked: getComputedStyle(document.body).pointerEvents,
        app: getComputedStyle(app).pointerEvents,
        scrollbar: getComputedStyle(app).getPropertyValue('--scrollbar-width'),
      };
    });
  await page.evaluate(() => document.body.style.setProperty('--scrollbar-width', '15px'));
  await add(page).click();
  await expect(menu(page)).toBeVisible();
  await expect.poll(inherited).toEqual({ locked: 'none', app: 'auto', scrollbar: '' });
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await expect(add(page)).toBeFocused();
});

test('the page does not scroll behind an open menu', async ({ page }) => {
  await openFeed(page);
  await page.evaluate(() => {
    document.querySelector('main')!.style.minHeight = '5000px';
  });
  await add(page).click();
  await expect(menu(page)).toBeVisible();
  await page.mouse.move(400, 500);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expect(menu(page)).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('a tap beside an open menu closes it and does not reach the page @smoke', async ({ page }) => {
    const run = await openFeed(page);
    await add(page).tap();
    await expect(menu(page)).toBeVisible();
    const box = (await menu(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    const seen = await pressed(page);
    await page.touchscreen.tap(run.x, run.y);
    await expect(menu(page)).toBeHidden();
    expect(await seen()).toEqual([]);
    await expect(page).toHaveURL('/');
  });
});
