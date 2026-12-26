import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const browserErrors = new WeakMap<Page, string[]>();

async function ready(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('html')).toHaveAttribute('data-theme', /light|dark/);
}
// Waits for the app to hydrate as well: until then its buttons have no handlers, so a click does nothing.
async function hydrated(page: Page) {
  await ready(page);
  await expect(page.locator('html')).toHaveAttribute('data-hydrated');
}
async function accessible(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(results.violations.map(({ id, nodes }) => ({ id, elements: nodes.map(({ target }) => target) }))).toEqual([]);
}
function appearance(page: Page, name: string) {
  return page.getByRole('radiogroup', { name: 'Appearance', exact: true }).getByRole('radio', { name, exact: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}
test.beforeEach(async ({ page, context }) => {
  const errors: string[] = [];
  browserErrors.set(page, errors);
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  await context.addCookies([{ name: 'kondis_session', value: 'normal', url: 'http://127.0.0.1:2411' }]);
  // Keep the fixture deterministic and offline, including map tiles and web fonts.
  await page.route(/https:\/\/(fonts\.(googleapis|gstatic)\.com|.*tile\.openstreetmap\.org)|\.woff2$/, (route) =>
    route.abort(),
  );
});
test.afterEach(({ page }) => {
  expect(browserErrors.get(page)).toEqual([]);
});
for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 390]) {
    test(`feed ${theme} at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');
      await ready(page);
      await expect(page.locator('.activity-card')).toHaveCount(2);
      const first = page.locator('.activity-card').first();
      await expect(first.locator('.activity-medal-stat')).toHaveCount(0);
      for (const key of ['distance', 'average', 'time']) {
        await expect(first.locator(`.stat-${key}`)).toBeVisible();
      }
      const metrics = await first.locator('.activity-feed-stats').boundingBox();
      expect(metrics?.width).toBeGreaterThan(width === 390 ? 250 : 200);
      await noOverflow(page);
      await accessible(page);
      await expect(page).toHaveScreenshot(`feed-${theme}-${width}.png`, {
        mask: [page.locator('.activity-card-map')],
        maxDiffPixelRatio: 0.01,
      });
      await info.attach('feed', { body: await page.screenshot(), contentType: 'image/png' });
    });
  }
  for (const width of [1280, 390]) {
    for (const [name, path] of [
      ['run', '/best-efforts/run/5k'],
      ['strength', '/best-efforts/strength/back-squat'],
    ] as const) {
      test(`${name} best efforts ${theme} at ${width}px`, async ({ page }, info) => {
        await page.setViewportSize({ width, height: 844 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(path);
        await ready(page);
        // The chart opens on the latest effort, years after the 2010 to 2015 history.
        await expect(page.getByTestId('progress-readout')).toContainText('Nov 30, 2026');
        await noOverflow(page);
        await accessible(page);
        await info.attach(`${name}-best-efforts`, { body: await page.screenshot(), contentType: 'image/png' });
        // Pinned over the history, which scrolls under it.
        await page.mouse.move(width / 2, 700);
        for (let step = 0; step < 15; step++) {
          await page.mouse.wheel(0, 120);
        }
        const chart = page.getByTestId('progress-chart');
        await expect.poll(() => chart.evaluate((element) => element.getBoundingClientRect().top)).toBe(64);
        await noOverflow(page);
        await accessible(page);
        await info.attach(`${name}-best-efforts-pinned`, { body: await page.screenshot(), contentType: 'image/png' });
      });
    }
  }
  for (const width of [1280, 390]) {
    test(`matched runs ${theme} at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/activities/route-run-30/matched-routes');
      await ready(page);
      await expect(page.getByRole('heading', { level: 1, name: 'Matched runs' })).toBeVisible();
      await expect(page.getByText('Route PR', { exact: true })).toBeVisible();
      // The chart opens on the run the page was opened from, in the middle of a history that scrolls both ways.
      const readout = page.getByTestId('progress-readout');
      await expect(readout).toContainText('Apr 28, 2024');
      const plot = page.getByRole('group', { name: 'Progress over time' });
      const scroll = await plot.evaluate((element) => ({
        left: element.scrollLeft,
        end: element.scrollWidth - element.clientWidth,
      }));
      expect(scroll.left).toBeGreaterThan(0);
      expect(scroll.left).toBeLessThan(scroll.end);
      const [shown, view] = [(await readout.boundingBox())!, (await plot.boundingBox())!];
      expect(Math.abs(shown.x + shown.width / 2 - (view.x + view.width / 2))).toBeLessThan(30);
      await noOverflow(page);
      await accessible(page);
      await info.attach('matched-runs', { body: await page.screenshot(), contentType: 'image/png' });
      // Pinned over the history, which scrolls under it.
      await page.mouse.move(width / 2, 700);
      for (let step = 0; step < 15; step++) {
        await page.mouse.wheel(0, 120);
      }
      const chart = page.getByTestId('progress-chart');
      await expect.poll(() => chart.evaluate((element) => element.getBoundingClientRect().top)).toBe(64);
      await noOverflow(page);
      await accessible(page);
      await info.attach('matched-runs-pinned', { body: await page.screenshot(), contentType: 'image/png' });
      // Its row is far down, where the history lists more as it is scrolled.
      await expect(async () => {
        await page.mouse.wheel(0, 1000);
        await expect(page.locator('[data-chart-key=route-run-30]')).toContainText('This run', { timeout: 200 });
      }).toPass();
    });
  }
  for (const width of [1280, 390]) {
    test(`you ${theme} at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/you');
      await ready(page);
      await expect(page.getByTestId('log-row')).toHaveCount(7);
      await expect(page.getByTestId('profile-record')).toHaveCount(4);
      await expect(page.getByRole('heading', { name: 'December 2026' })).toBeVisible();
      await expect(page.getByTestId('month-totals').first()).toContainText('5 activities');
      await noOverflow(page);
      await accessible(page);
      await info.attach('you', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    });
  }
  for (const width of [1280, 390]) {
    test(`record ${theme} at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');
      await hydrated(page);
      await page.getByRole('button', { name: 'Record', exact: true }).click();
      const record = page.getByRole('dialog', { name: 'Record' });
      await expect(record.getByRole('button', { name: 'Start a workout', exact: true })).toBeVisible();
      await expect(record.getByRole('button', { name: 'Repeat Evening workout', exact: true })).toBeVisible();
      await expect(record.getByRole('link', { name: 'Leg day', exact: true })).toBeVisible();
      // On a phone the dialog sits on the bottom edge, like a sheet. It opens by
      // scaling up from 90%, so measure once that transition has settled.
      if (width === 390) {
        await expect
          .poll(async () => {
            const sheet = await record.boundingBox();
            return Math.round((sheet?.y ?? 0) + (sheet?.height ?? 0));
          })
          .toBe(844);
      }
      await noOverflow(page);
      await accessible(page);
      await info.attach('record', { body: await page.screenshot(), contentType: 'image/png' });
      await page.keyboard.press('Escape');
      await expect(record).not.toBeVisible();
    });
  }
  for (const path of ['/login', '/settings', '/activities/visual-run']) {
    test(`${path} ${theme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(path);
      await ready(page);
      await expect(appearance(page, 'System')).toBeChecked();
      await noOverflow(page);
      await accessible(page);
      await info.attach(path, { body: await page.screenshot(), contentType: 'image/png' });
    });
  }
  test(`documentation and API ${theme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: theme });
    for (const port of [2413, 2415]) {
      await page.goto(`http://127.0.0.1:${port}/`);
      await ready(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await noOverflow(page);
      await accessible(page);
      await info.attach(`docs-${port}`, { body: await page.screenshot(), contentType: 'image/png' });
    }
    await page.goto('http://127.0.0.1:2414/');
    await ready(page);
    await expect(page.locator('.scalar-api-reference')).toBeVisible();
    const sidebar = page.getByRole('complementary', { name: 'Sidebar for Kondis API' });
    await expect(sidebar).toBeVisible();
    expect(
      await sidebar.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + 100);
        return element.contains(target);
      }),
    ).toBe(true);
    expect(
      await page
        .locator('.scalar-app')
        .evaluateAll((elements) =>
          elements
            .filter((element) => !element.classList.contains('scalar-api-reference'))
            .every((element) => getComputedStyle(element).minHeight === '0px'),
        ),
    ).toBe(true);
    await appearance(page, theme === 'dark' ? 'Light' : 'Dark').check();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'dark' ? 'light' : 'dark');
    await appearance(page, 'System').check();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await info.attach('api', { body: await page.screenshot(), contentType: 'image/png' });
  });
  test(`landing ${theme} mobile`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('http://127.0.0.1:2412/');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Track your runs and rides on your own server.');
    await noOverflow(page);
    await accessible(page);
  });
}
test('appearance follows the system and retains explicit preference', async ({ page }) => {
  await page.goto('/');
  await hydrated(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await appearance(page, 'Light').check();
  await page.reload();
  await hydrated(page);
  await expect(appearance(page, 'Light')).toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await appearance(page, 'System').check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
test('mobile menus stay visible and support keyboard dismissal', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await hydrated(page);
  await page.getByLabel('Add activity', { exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Upload activity', exact: true })).toBeVisible();
  await noOverflow(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: 'Upload activity', exact: true })).not.toBeVisible();
});
for (const fixture of ['empty', 'unavailable']) {
  test(`${fixture} feed`, async ({ page, context }) => {
    await context.addCookies([{ name: 'kondis_session', value: fixture, url: 'http://127.0.0.1:2411' }]);
    await page.goto('/');
    await expect(page.locator('.activity-card')).toHaveCount(0);
    await expect(page.locator(fixture === 'empty' ? '.empty-state' : '.notice')).toBeVisible();
    await accessible(page);
  });
}
test.describe('Swedish locale', () => {
  test.use({ locale: 'sv-SE' });
  test('Swedish HTML matches hydration and client navigation', async ({ page }) => {
    const response = await page.goto('/');
    expect(await response!.text()).toContain('<html lang="sv">');
    await expect(page.locator('html')).toHaveAttribute('lang', 'sv');
    await expect(page.locator('.stat-average').first()).toContainText('Tempo');
    await expect(page.locator('.activity-tag').first()).toHaveText('Långpass');
    await page.locator('.activity-card-summary').first().click();
    await expect(page.locator('h1')).toHaveText('Morning run');
    await expect(page.getByLabel('Utseende', { exact: true })).toBeVisible();
  });
});
test('long feed only initializes maps near the viewport', async ({ page, context }, info) => {
  await context.addCookies([{ name: 'kondis_session', value: 'long-feed', url: 'http://127.0.0.1:2411' }]);
  const started = Date.now();
  await page.goto('/');
  await expect(page.locator('.activity-card')).toHaveCount(200);
  await expect(page.locator('.leaflet-container').first()).toBeVisible();
  const maps = await page.locator('.leaflet-container').count();
  expect(maps).toBeLessThan(10);
  await info.attach('feed-performance', {
    body: JSON.stringify({ activities: 200, maps, readyMs: Date.now() - started }),
    contentType: 'application/json',
  });
  await page.locator('.activity-card').nth(100).scrollIntoViewIfNeeded();
  await expect(page.locator('.activity-card').nth(100).locator('.leaflet-container')).toBeVisible();

  // Maps the view has left are taken down, and drawn again on the way back.
  const canvases = page.locator('.activity-card-map canvas');
  const first = page.locator('.activity-card').first().locator('.activity-card-map canvas');
  await expect(first).toHaveCount(0);
  expect(await canvases.count()).toBeLessThan(10);
  // Listeners that stay on the container keep the removed map and its canvas in memory.
  const listeners = () =>
    page
      .locator('.activity-card-map .route-map')
      .first()
      .evaluate((map) => Object.keys((map as { _leaflet_events?: object })._leaflet_events ?? {}).length);
  expect(await listeners()).toBe(0);
  for (let visit = 0; visit < 3; visit++) {
    await page.evaluate(() => scrollTo(0, 0));
    await expect(first).toBeVisible();
    await expect.poll(() => canvases.count()).toBeLessThan(10);
    await page.evaluate(() => scrollTo(0, 10_000));
    await expect(first).toHaveCount(0);
  }
  expect(await listeners()).toBe(0);
});

test('photo viewer traps focus, changes photos and restores focus', async ({ page }) => {
  await page.goto('/activities/visual-photos');
  await hydrated(page);
  const open = page.getByRole('button', { name: 'Sample route photo 1' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Sample route photo 1' });
  await expect(dialog).toBeVisible();
  await accessible(page);
  await page.keyboard.press('Tab');
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Sample route photo 2');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(open).toBeFocused();
});
test('a video shows its duration, and plays in the viewer with its poster', async ({ page }, info) => {
  await page.goto('/activities/visual-video');
  await hydrated(page);
  const open = page.getByRole('button', { name: 'Activity video' });
  const tile = page.locator('figure').filter({ has: open });
  await expect(tile.getByRole('img', { name: 'Video, 1:23' })).toBeVisible();
  await expect(tile.getByTestId('video-duration-pill')).toHaveText('1:23');
  await info.attach('video tile', { body: await tile.screenshot(), contentType: 'image/png' });
  await accessible(page);

  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Activity video' });
  await expect(dialog).toBeVisible();
  const video = dialog.getByTestId('lightbox-video');
  await expect(video).toHaveAttribute('poster', 'http://127.0.0.1:2410/photo.svg');
  await expect(video).toHaveAttribute('src', 'http://127.0.0.1:2410/video.mp4');
  expect(await video.evaluate((element: HTMLVideoElement) => element.controls && element.paused)).toBe(true);
  await expect(dialog.getByRole('img', { name: 'Video 1 of 2' })).toBeVisible();
  await accessible(page);

  // With the player focused, the arrows are the player's; elsewhere they change items.
  await video.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Activity video');
  await dialog.getByRole('button', { name: 'Next image' }).click();
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Sample route photo 1');
  await expect(page.getByTestId('lightbox-video')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
});
test('activity editor removes and reorders photos when saved', async ({ page }, info) => {
  const photoRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/\/images\/photo-/.test(path)) {
      photoRequests.push(`${request.method()} ${path.replace(/^.*\/images\//, '')} ${request.postData() ?? ''}`.trim());
    }
  });
  await page.goto('/activities/visual-photos');
  await hydrated(page);
  await page.getByRole('button', { name: 'Edit activity metadata' }).click();
  const editor = page.getByTestId('activity-photo-editor');
  await expect(editor.getByTestId('activity-photo-row')).toHaveCount(3);
  await info.attach('photo editor', { body: await editor.screenshot(), contentType: 'image/png' });
  await accessible(page);

  // The third photo becomes the cover, and the second goes.
  const rows = editor.getByTestId('activity-photo-row');
  await rows.nth(2).getByRole('button', { name: 'Move up' }).click();
  await rows.nth(1).getByRole('button', { name: 'Move up' }).click();
  await expect(rows.first().getByRole('img')).toHaveAccessibleName('Photo 1 of 3');
  await editor.getByRole('button', { name: 'Remove photo 3' }).click();
  await expect(rows).toHaveCount(2);
  await info.attach('photo editor after changes', { body: await editor.screenshot(), contentType: 'image/png' });
  expect(photoRequests).toEqual([]);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).not.toBeVisible();
  expect(photoRequests).toEqual(['DELETE photo-2', 'PATCH photo-3 {"sortOrder":0}', 'PATCH photo-1 {"sortOrder":1}']);
});
test('appearance remains usable without local storage', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => {
      throw new Error('Storage disabled');
    };
    Storage.prototype.setItem = () => {
      throw new Error('Storage disabled');
    };
    Storage.prototype.removeItem = () => {
      throw new Error('Storage disabled');
    };
  });
  await page.goto('/login');
  await hydrated(page);
  await appearance(page, 'Dark').check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(errors).toEqual([]);
});

test('canvas map colors follow appearance changes', async ({ page }) => {
  await page.goto('/');
  const canvas = page.locator('.activity-card-map canvas').first();
  await expect(canvas).toBeVisible();
  for (const name of ['Light', 'Dark']) {
    await appearance(page, name).check();
    await expect
      .poll(() =>
        canvas.evaluate((element) => {
          const hex = getComputedStyle(document.documentElement).getPropertyValue('--chart-route').trim();
          const expected = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
          const pixels = (element as HTMLCanvasElement)
            .getContext('2d')!
            .getImageData(0, 0, (element as HTMLCanvasElement).width, (element as HTMLCanvasElement).height).data;
          let matches = 0;
          for (let index = 0; index < pixels.length; index += 4) {
            if (expected.every((value, channel) => pixels[index + channel] === value) && pixels[index + 3] === 255) {
              matches++;
            }
          }
          return matches;
        }),
      )
      .toBeGreaterThan(20);
  }
});

test('the best efforts chart and its history follow each other', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/best-efforts/run/5k');
  await hydrated(page);
  const readout = page.getByTestId('progress-readout');
  const plot = page.getByRole('group', { name: '5K' });
  // The effort the chart reads out for where the history is scrolled to: the row whose top is nearest the
  // chart's bottom edge. The chart counts a column once its centre is in view, and the list a row the same
  // way, so once more than half of the row under the chart has slid beneath it the readout moves on to the
  // next (newestInView in progress-chart.ts, as on Android and iOS).
  const rowUnderChart = () =>
    page.evaluate(() => {
      const floor = document.querySelector('[data-testid=progress-chart]')!.getBoundingClientRect().bottom;
      const rows = [...document.querySelectorAll<HTMLElement>('[data-chart-key]')];
      let nearest: HTMLElement | undefined;
      let nearestDistance = Infinity;
      for (const row of rows) {
        const distance = Math.abs(row.getBoundingClientRect().top - floor);
        if (distance < nearestDistance) {
          nearest = row;
          nearestDistance = distance;
        }
      }
      return nearest?.querySelector('strong')?.textContent;
    });
  // The row under the chart once the readout names it. The chart follows the list, and the list the chart, a
  // frame behind, so wait for the two to agree before reading it.
  const inStep = async () => {
    const row = await rowUnderChart();
    const shown = await readout.textContent();
    return row && shown?.includes(row) ? row : undefined;
  };
  await expect(readout).toContainText('Nov 30, 2026');

  // The arrow keys step back through the efforts, one column at a time.
  await plot.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(readout).toContainText('Nov 20, 2026');
  await page.keyboard.press('End');
  await expect(readout).toContainText('Nov 30, 2026');
  await page.keyboard.press('Escape');

  // Scrolling the history moves the chart to the effort under it. A wheel event returns before the page has
  // scrolled, so wait for the last one to land before reading the row.
  const top = await page.evaluate(() => scrollY);
  await page.mouse.move(640, 760);
  for (let step = 0; step < 20; step++) {
    await page.mouse.wheel(0, 120);
  }
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(top + 20 * 120);
  await expect.poll(inStep).toBeTruthy();
  const listed = await inStep();
  const scrolled = await plot.evaluate((element) => element.scrollLeft);

  // Dragging the chart glides the history so the effort at its right edge sits under it.
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + 200, box.y + 80);
  await page.mouse.down();
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(box.x + 200 + step * 30, box.y + 80);
  }
  await page.mouse.up();
  expect(await plot.evaluate((element) => element.scrollLeft)).toBeLessThan(scrolled);
  await page.mouse.move(box.x + box.width / 2, 20);
  await expect.poll(inStep).toBeTruthy();
  expect(await inStep()).not.toBe(listed);
});
