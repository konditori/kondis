import { activityControllerListRecent, defaults } from '@kondis/sdk/effect';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runEffect } from 'src/effect';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { utils as e2e, testAssetDirectory } from 'src/utils';

const serverUrl = process.env.KONDIS_E2E_SERVER_URL!;
const fitFixturePath = 'activities/running/2015-hindas/2015-06-22-run.fit';

// The session header that src/utils installs for the SDK.
const sessionHeaders = () => defaults.headers as Record<string, string>;

const createKey = async (scopes: string[]) => {
  const response = await fetch(`${serverUrl}/connections`, {
    method: 'POST',
    headers: { ...sessionHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'e2e upload key', scopes, expiresInDays: 1 }),
  });
  expect(response.status).toBe(201);
  const { id, secret } = (await response.json()) as { id: string; secret: string };
  return { id, headers: { Authorization: `Bearer ${secret}` } };
};

const revokeKey = (id: string) =>
  fetch(`${serverUrl}/connections/${id}`, {
    method: 'DELETE',
    headers: { ...sessionHeaders(), 'Content-Type': 'application/json' },
  });

beforeEach(e2e.cleanup);
afterAll(e2e.cleanup);

describe('API keys on /api/v1', () => {
  it('uploads a FIT file with an activities:import key and nothing more', async () => {
    const key = await createKey(['activities:import']);
    try {
      const form = new FormData();
      form.append('file', new Blob([await readFile(resolve(testAssetDirectory, fitFixturePath))]), 'ride.fit');
      const upload = await fetch(`${serverUrl}/upload/activity`, { method: 'POST', headers: key.headers, body: form });
      expect(upload.status).toBe(201);

      const list = await fetch(`${serverUrl}/activities`, { headers: key.headers });
      expect(list.status).toBe(403);
      expect(list.headers.get('WWW-Authenticate')).toContain('insufficient_scope');

      await expect
        .poll(
          async () => {
            const { activities } = await runEffect(activityControllerListRecent({}));
            return activities.length;
          },
          { timeout: 25_000 },
        )
        .toBe(1);
    } finally {
      await revokeKey(key.id);
    }

    const afterRevoke = await fetch(`${serverUrl}/auth/me`, { headers: key.headers });
    expect(afterRevoke.status).toBe(401);
  });
});
