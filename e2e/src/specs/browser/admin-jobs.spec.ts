import { expect, test } from '../../browser/fixtures';

test('an administrator has the card size of older photos made', async ({ page }) => {
  await page.goto('/admin/jobs');
  await page.waitForLoadState('networkidle');
  const answered = page.waitForResponse((response) => response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Make card size for older photos' }).click();
  const response = await answered;
  expect(response.status()).toBe(204);
  expect(response.request().postDataJSON()).toEqual({ name: 'make-medium-photos' });
  await expect(page.getByText('Older photos are queued.')).toBeVisible();
});

test('an administrator has the failed photos processed again', async ({ page }) => {
  await page.goto('/admin/jobs');
  await page.waitForLoadState('networkidle');
  const button = page.getByRole('button', { name: 'Process failed photos again' });
  const message = page.getByText('Failed photos are queued.');
  const error = page.getByText('Could not queue the failed photos.');

  await page.route('**/api/v1/jobs', (route) => route.abort());
  await button.click();
  await expect(error).toBeVisible();
  await expect(message).toBeHidden();
  await page.unroute('**/api/v1/jobs');

  // The request is held back, so the button is seen waiting for it.
  const held = Promise.withResolvers<void>();
  await page.route('**/api/v1/jobs', async (route) => {
    await held.promise;
    await route.continue();
  });
  const answered = page.waitForResponse((response) => response.request().method() === 'POST');
  await button.click();
  await expect(button).toBeDisabled();
  await expect(error).toBeHidden();
  held.resolve();
  const response = await answered;
  expect(response.status()).toBe(204);
  expect(response.request().postDataJSON()).toEqual({ name: 'reprocess-failed-photos' });

  await expect(message).toBeVisible();
  await expect(button).toBeEnabled();
  await expect(page.getByRole('cell', { name: 'Queued all activity images for processing' })).toBeVisible();
});
