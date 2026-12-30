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
        locked: document.body.style.pointerEvents,
        body: getComputedStyle(document.body).pointerEvents,
        app: getComputedStyle(app).pointerEvents,
        scrollbar: getComputedStyle(app).getPropertyValue('--scrollbar-width'),
      };
    });
  // Safari restyles the last element of the body when a menu comes after it, so that must not be the page.
  expect(await page.evaluate(() => document.body.childElementCount)).toBeGreaterThan(1);
  await page.evaluate(() => document.body.style.setProperty('--scrollbar-width', '15px'));
  await add(page).click();
  await expect(menu(page)).toBeVisible();
  await expect.poll(inherited).toEqual({ locked: 'none', body: 'auto', app: 'auto', scrollbar: '' });
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await expect(add(page)).toBeFocused();
});

/**
Opens the dialog to record something, and resolves to a place on its text.
*/
async function openDialog(page: Page) {
  await page.getByRole('button', { name: 'Record', exact: true }).first().click();
  const text = page.locator('#record-strength');
  await expect(text).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('style', /pointer-events: none/);
  const box = (await text.boundingBox())!;
  return { x: box.x + 20, y: box.y + box.height / 2 };
}

test('a press in a dialog leaves the styles of the page alone @smoke', async ({ page }) => {
  await openFeed(page);
  // During a press the body holds `user-select: none`, which is inherited like the lock behind a menu.
  const selectable = () =>
    page.evaluate(() => {
      const selectionOf = (element: Element) => getComputedStyle(element).getPropertyValue('-webkit-user-select');
      return {
        body: document.body.style.webkitUserSelect,
        computed: selectionOf(document.body),
        app: selectionOf(document.body.firstElementChild!),
      };
    });
  const { app, computed } = await selectable();
  const text = await openDialog(page);
  await page.mouse.move(text.x, text.y);
  await page.mouse.down();
  expect(await selectable()).toEqual({ body: 'none', computed, app });
  await page.mouse.up();
  expect(await selectable()).toEqual({ body: '', computed, app });
});

/**
Runs an action and resolves to how many elements each style update during it reached.
*/
async function restyled(page: Page, action: () => Promise<void>) {
  const session = await page.context().newCDPSession(page);
  const counts: number[] = [];
  session.on('Tracing.dataCollected', ({ value }) => {
    for (const { name, args } of value as unknown as { name: string; args?: { elementCount?: number } }[]) {
      if (name === 'UpdateLayoutTree') {
        counts.push(args?.elementCount ?? 0);
      }
    }
  });
  await session.send('Tracing.start', {
    transferMode: 'ReportEvents',
    traceConfig: { includedCategories: ['devtools.timeline', 'blink'] },
  });
  await action();
  await page.waitForTimeout(200);
  const complete = new Promise((resolve) => session.once('Tracing.tracingComplete', resolve));
  await session.send('Tracing.end');
  await complete;
  return counts;
}

const countElements = (page: Page) =>
  page.evaluate(() => document.body.firstElementChild!.querySelectorAll('*').length);

test('a press in a dialog restyles only the dialog', async ({ page }) => {
  await openFeed(page);
  const text = await openDialog(page);
  await page.mouse.move(text.x, text.y);
  await page.waitForTimeout(500);

  const counts = await restyled(page, async () => {
    await page.mouse.down();
    await page.waitForTimeout(200);
    await page.mouse.up();
  });
  expect(counts.length).toBeGreaterThan(0);
  expect(Math.max(...counts)).toBeLessThan(await countElements(page));
});

test('a selection that starts in a dialog or a popover does not reach the page @smoke', async ({ page }) => {
  await openFeed(page);
  const drag = async (from: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(300, 400, { steps: 5 });
    await page.mouse.move(200, 100, { steps: 5 });
    const onPage = await page.evaluate(() => {
      const selection = getSelection()!;
      const app = document.body.firstElementChild!;
      return selection.isCollapsed ? '' : [...app.children].some((child) => selection.containsNode(child, true));
    });
    await page.mouse.up();
    return onPage;
  };
  expect(await drag(await openDialog(page))).toBeFalsy();
  await page.keyboard.press('Escape');
  await expect(page.locator('#record-strength')).toBeHidden();

  await page.getByRole('button', { name: 'Open notifications' }).click();
  const title = page.getByRole('heading', { name: 'Notifications' });
  await expect(title).toBeVisible();
  const box = (await title.boundingBox())!;
  expect(await drag({ x: box.x + box.width / 2, y: box.y + box.height / 2 })).toBeFalsy();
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

  test('a tap in a popover restyles only the popover', async ({ page }) => {
    await openFeed(page);
    // `hasTouch` alone leaves the mouse as the main pointer.
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setEmitTouchEventsForMouse', { enabled: false });
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);

    await page.getByRole('button', { name: 'Open notifications' }).tap();
    const title = page.getByRole('heading', { name: 'Notifications' });
    await expect(title).toBeVisible();
    await page.waitForTimeout(500);
    const box = (await title.boundingBox())!;
    const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];

    const counts = await restyled(page, async () => {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.body.style.webkitUserSelect)).toBe('none');
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    });
    expect(counts.length).toBeGreaterThan(0);
    expect(Math.max(...counts)).toBeLessThan(await countElements(page));
  });
});
