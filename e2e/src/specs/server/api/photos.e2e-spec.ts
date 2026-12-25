import { activityImageControllerList, defaults, userControllerDeleteAvatar } from '@kondis/sdk/effect';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { runEffect } from 'src/effect';
import { utils as e2e } from 'src/utils';

const serverUrl = process.env.KONDIS_E2E_SERVER_URL!;
const fitFixturePath = 'activities/running/2015-hindas/2015-06-22-run.fit';
// A photo of a phone held upright, 240×320 when it is turned the right way.
const heicPath = resolve(import.meta.dirname, '../../../../../server/test/fixtures/heic/portrait.heic');

// The session header that src/utils installs for the SDK.
const headers = () => defaults.headers as Record<string, string>;

const upload = async (path: string) => {
  const form = new FormData();
  form.append('file', new Blob([await readFile(heicPath)], { type: 'image/heic' }), 'IMG_0001.HEIC');
  const response = await fetch(`${serverUrl}${path}`, { method: 'POST', headers: headers(), body: form });
  expect(response.status, await response.clone().text()).toBe(201);
  return response;
};

const download = async (path: string) => {
  const response = await fetch(new URL(path, serverUrl), { headers: headers() });
  expect(response.status).toBe(200);
  return { type: response.headers.get('content-type'), bytes: Buffer.from(await response.arrayBuffer()) };
};

beforeEach(e2e.cleanup);
afterAll(e2e.cleanup);

describe('HEIC photos from a phone', () => {
  it('shows one on an activity, and keeps the original', async () => {
    const activity = await e2e.createActivity(fitFixturePath);

    await upload(`/activities/${activity.id}/images`);

    // Only photos that are ready are listed.
    await expect
      .poll(() => runEffect(activityImageControllerList({ id: activity.id })), { timeout: 10_000 })
      .toMatchObject([{ status: 'ready', width: 240, height: 320 }]);
    const [photo] = await runEffect(activityImageControllerList({ id: activity.id }));
    const preview = await download(photo.preview!);
    expect(preview.type).toBe('image/jpeg');
    expect(preview.bytes.subarray(0, 2).toString('hex')).toBe('ffd8');
    const thumbnail = await download(photo.thumbnail!);
    expect(thumbnail.type).toBe('image/webp');
    const original = await download(photo.original!);
    expect(original.bytes.equals(await readFile(heicPath))).toBe(true);
  });

  it('takes one as a profile picture', async () => {
    const response = await upload('/users/me/avatar');
    try {
      const { avatarUrl } = (await response.json()) as { avatarUrl: string };
      // The self-hosted server answers before it has made the picture.
      const status = async () => {
        const picture = await fetch(new URL(avatarUrl, serverUrl), { headers: headers() });
        return picture.status;
      };
      await expect.poll(status, { timeout: 10_000 }).toBe(200);
      const avatar = await download(avatarUrl);
      expect(avatar.type).toBe('image/webp');
      expect(avatar.bytes.subarray(8, 12).toString()).toBe('WEBP');
    } finally {
      await runEffect(userControllerDeleteAvatar());
    }
  });
});
