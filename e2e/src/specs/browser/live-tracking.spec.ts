import type { LiveActivityDtoOutput } from '@kondis/sdk';
import { expect, test } from '../../browser/fixtures';

const headers = { origin: 'http://127.0.0.1:2396' };

test('adds new points to the route of a shared recording', async ({ browser, page }) => {
  const api = page.request;
  const created = await api.post('/api/v1/live-activities', {
    headers,
    data: { clientSessionId: crypto.randomUUID(), sport: 'run', startedAt: new Date().toISOString() },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as LiveActivityDtoOutput;
  const append = async (from: number, to: number) => {
    const response = await api.post(`/api/v1/live-activities/${id}/points`, {
      headers,
      data: {
        elapsedSeconds: to,
        distanceMeters: to * 10,
        points: Array.from({ length: to - from + 1 }, (_, index) => ({
          sequence: from + index,
          recordedAt: new Date().toISOString(),
          latitude: 57.7 + (from + index) / 10_000,
          longitude: 11.9,
          accuracyMeters: 5,
        })),
      },
    });
    expect(response.status()).toBe(201);
  };
  await append(1, 2);
  const share = await api.post(`/api/v1/live-activities/${id}/share`, { headers });
  const { token } = (await share.json()) as { token: string };

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const viewer = await context.newPage();
    await viewer.route('https://tile.openstreetmap.org/**', (route) => route.abort());
    await viewer.goto(`http://127.0.0.1:2396/live/${token}`);
    const points = viewer.locator('article', { hasText: 'GPS points' }).locator('strong');
    await expect(points).toHaveText('2');

    await append(3, 7);
    const polled = await viewer.waitForResponse((response) => response.url().endsWith(`/shared/${token}?after=2`));
    expect(((await polled.json()) as LiveActivityDtoOutput).route).toHaveLength(5);
    await expect(points).toHaveText('7');

    await append(8, 8);
    await viewer.waitForResponse((response) => response.url().endsWith('?after=7'));
    await expect(points).toHaveText('8');
  } finally {
    await context.close();
    await api.delete(`/api/v1/live-activities/${id}`, { headers });
  }
});
