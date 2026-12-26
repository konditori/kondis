import type { Page } from '@playwright/test';

export const rowsOf = (page: Page) => page.locator('[data-chart-key]');
export const loadMore = (page: Page) => page.getByRole('button', { name: 'Load more', exact: true });
export const scrollToEnd = (page: Page) => page.evaluate(() => scrollTo(0, document.body.scrollHeight));

/**
Keeps rows from being listed as the end of the list comes near, as when that is not supported.
*/
export const withoutScrollLoading = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  });

/**
The name of the row under the pinned chart, which is the one the chart reads.
*/
export const rowUnderChart = (page: Page) =>
  page.evaluate(() => {
    const floor = document.querySelector('[data-testid=progress-chart]')!.getBoundingClientRect().bottom;
    const row = [...document.querySelectorAll('[data-chart-key]')].find(
      (element) => element.getBoundingClientRect().bottom > floor + 2,
    );
    return row?.textContent?.match(/(Ride|Run) \d+/)?.[0];
  });
