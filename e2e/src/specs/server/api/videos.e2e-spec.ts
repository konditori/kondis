import {
  activityImageControllerList,
  activityVideoControllerCreate,
  activityVideoControllerGet,
  activityVideoControllerUploadChunk,
  capabilitiesControllerGet,
  defaults,
} from '@kondis/sdk/effect';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { runEffect } from 'src/effect';
import { clipMp4 } from 'src/fixtures/video';
import { utils as e2e } from 'src/utils';

const fitFixturePath = 'activities/running/2015-hindas/2015-06-22-run.fit';

beforeEach(e2e.cleanup);
afterAll(e2e.cleanup);

const waitForVideo = async (activityId: string, videoId: string) => {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const { video } = await runEffect(activityVideoControllerGet({ activityId, videoId }));
    if (video.status === 'ready' || video.status === 'failed' || Date.now() > deadline) {
      return video;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
};

describe('activity videos', () => {
  it('says the server takes videos', async () => {
    const capabilities = await runEffect(capabilitiesControllerGet());

    expect(capabilities.uploads.video).toMatchObject({ enabled: true, chunkBytes: 16 * 1024 * 1024 });
  });

  it('uploads a video, converts it and serves it with the activity', async () => {
    const activity = await e2e.createActivity(fitFixturePath);
    const clip = clipMp4();

    const created = await runEffect(
      activityVideoControllerCreate({
        id: activity.id,
        activityVideoCreateDto: { filename: 'clip.mp4', size: clip.length, caption: 'Test pattern' },
      }),
    );
    expect(created.upload).toMatchObject({ size: clip.length, received: 0 });

    const sent = await runEffect(
      activityVideoControllerUploadChunk({
        activityId: activity.id,
        videoId: created.video.id,
        offset: 0,
        body: new Blob([new Uint8Array(clip)]),
      }),
    );
    expect(sent.upload.received).toBe(clip.length);

    // A client that lost the answer sends the chunk again and learns that it arrived.
    const again = await runEffect(
      activityVideoControllerUploadChunk({
        activityId: activity.id,
        videoId: created.video.id,
        offset: 0,
        body: new Blob([new Uint8Array(clip)]),
      }),
    );
    expect(again.upload.received).toBe(clip.length);

    const video = await waitForVideo(activity.id, created.video.id);
    expect(video).toMatchObject({ kind: 'video', status: 'ready', width: 64, height: 48, caption: 'Test pattern' });
    expect(video.durationMs).toBeGreaterThan(500);
    expect(video.durationMs).toBeLessThan(1500);
    expect(video.thumbnail).toBeTruthy();

    const media = await runEffect(activityImageControllerList({ id: activity.id }));
    expect(media.map(({ id, kind }) => ({ id, kind }))).toEqual([{ id: created.video.id, kind: 'video' }]);

    const response = await fetch(new URL(video.video!, defaults.baseUrl), {
      headers: defaults.headers as Record<string, string>,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    const mp4 = new Uint8Array(await response.arrayBuffer());
    expect(new TextDecoder().decode(mp4.slice(4, 8))).toBe('ftyp');
  });

  it('refuses a chunk that skips ahead', async () => {
    const activity = await e2e.createActivity(fitFixturePath);
    const created = await runEffect(
      activityVideoControllerCreate({
        id: activity.id,
        activityVideoCreateDto: { filename: 'long.mov', size: 20 * 1024 * 1024 },
      }),
    );

    await expect(
      runEffect(
        activityVideoControllerUploadChunk({
          activityId: activity.id,
          videoId: created.video.id,
          offset: 16 * 1024 * 1024,
          body: new Blob([new Uint8Array(4 * 1024 * 1024)]),
        }),
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
});
