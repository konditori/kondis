/* eslint-disable unicorn/no-null -- The API answers missing values as JSON null, not undefined. */
import type { ActivityDetailDtoOutput, ActivityImageDtoOutput } from '@kondis/sdk';
import type { Page } from '@playwright/test';
import { expect, test } from '../../browser/fixtures';
import { png } from '../../fixtures/png';

const headers = { origin: 'http://127.0.0.1:2396' };
const upload = { size: 1000, received: 1000, chunkSize: 1000 };
const picture = '/api/v1/activity-images/clip/preview';

type Video = Omit<ActivityImageDtoOutput, 'kind' | 'status'> & { kind: string; status: string };

const processing: Video = {
  id: '00000000-0000-4000-8000-00000000c11b',
  kind: 'video',
  caption: null,
  sortOrder: 0,
  width: 1080,
  height: 1920,
  durationMs: 83_000,
  status: 'processing',
  progress: 0.4,
  error: null,
  thumbnail: null,
  preview: null,
  original: null,
  video: null,
};

async function createRun(page: Page) {
  const created = await page.request.post('/api/v1/activities', {
    headers,
    data: {
      sport: 'run',
      name: 'Run with a video',
      description: null,
      tags: [],
      startedAt: new Date().toISOString(),
      timezoneOffsetMinutes: 0,
      metrics: {
        elapsedTime: 1800,
        movingTime: 1800,
        distance: 6000,
        elevationGain: null,
        elevationLoss: null,
        avgSpeed: null,
        maxSpeed: null,
        avgHr: null,
        maxHr: null,
        avgCadence: null,
        maxCadence: null,
        avgPower: null,
        maxPower: null,
        normalizedPower: null,
        calories: null,
      },
      streams: [],
      laps: [],
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as ActivityDetailDtoOutput).id;
}

/**
Answers for a server that converts videos, which this one may not, and that has one video of the activity.
*/
async function serveVideo(page: Page, activityId: string, initial: Video) {
  const server: { video?: Video } = { video: initial };
  const ready = () => (server.video?.status === 'ready' ? [server.video] : []);
  await page.route('**/api/v1/capabilities', async (route) => {
    const response = await route.fetch();
    const capabilities = (await response.json()) as { uploads: { video: object } };
    capabilities.uploads.video = { ...capabilities.uploads.video, enabled: true };
    await route.fulfill({ response, json: capabilities });
  });
  await page.route(`**/api/v1/activities/${activityId}/videos`, (route) =>
    route.fulfill({
      json: server.video && ready().length === 0 ? [{ video: server.video, upload, filename: 'finish.mov' }] : [],
    }),
  );
  await page.route(`**/api/v1/activities/${activityId}/videos/*`, (route) =>
    route.fulfill({ json: { video: server.video, upload } }),
  );
  await page.route(`**/api/v1/activities/${activityId}/images`, (route) => route.fulfill({ json: ready() }));
  await page.route(`**/api/v1/activities/${activityId}/images/*`, (route) => {
    expect(route.request().method()).toBe('DELETE');
    server.video = undefined;
    return route.fulfill({ status: 204 });
  });
  await page.route(`**${picture}`, (route) => route.fulfill({ contentType: 'image/png', body: png(1) }));
  return server;
}

test('shows a video that is still being converted after a reload, and then the video itself', async ({ page }) => {
  const activityId = await createRun(page);
  const server = await serveVideo(page, activityId, processing);
  const tile = page.getByTestId('pending-video');

  await page.goto(`/activities/${activityId}`);
  await expect(tile).toContainText('finish.mov');
  await page.reload();
  await expect(tile).toHaveCount(1);
  await expect(tile).toContainText('finish.mov');
  await expect(tile).toContainText('Processing video… 40%');

  server.video = { ...processing, status: 'ready', progress: null, preview: picture, video: picture };
  await expect(page.getByRole('button', { name: 'Activity video' })).toBeVisible();
  await expect(tile).toHaveCount(0);
});

test('lets the athlete remove a video that could not be converted', async ({ page }) => {
  const activityId = await createRun(page);
  const error = 'The video is longer than 30 minutes';
  await serveVideo(page, activityId, { ...processing, status: 'failed', progress: null, error });
  const tile = page.getByTestId('pending-video');

  await page.goto(`/activities/${activityId}`);
  await expect(tile).toContainText(`This video could not be processed. ${error}`);
  await tile.getByRole('button', { name: 'Remove video' }).click();
  await expect(tile).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Run with a video' })).toBeVisible();
  await expect(tile).toHaveCount(0);
});
