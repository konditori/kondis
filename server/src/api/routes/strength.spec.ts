import { describe, expect, it, vi } from 'vitest';

import { createApiApp } from 'src/api/app';
import { MAX_STRENGTHLOG_CSV_LENGTH } from 'src/strength/strengthlog-import';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const IMPORT_ID = '00000000-0000-4000-8000-000000000004' as const;

describe('API strength routes', () => {
  it('takes a StrengthLog CSV as long as the import allows, and refuses a body past that', async () => {
    const queueStrengthLogImport = vi.fn(() => Promise.resolve({ importId: IMPORT_ID, workouts: 450 }));
    const app = createApiApp(newApiDependencies({ strength: { queueStrengthLogImport }, users: newApiUsers() }));
    const send = (csv: string) =>
      app.request('/strength/import/strengthlog', {
        method: 'POST',
        headers: { ...apiAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv }),
      });

    // Years of workouts: far more than other JSON bodies may hold.
    const csv = `workout,start\r\n${'Upper,1672679640000\r\n'.repeat(Math.floor((MAX_STRENGTHLOG_CSV_LENGTH - 20) / 21))}`;
    const accepted = await send(csv);
    expect(accepted.status).toBe(202);
    await expect(accepted.json()).resolves.toEqual({ importId: IMPORT_ID, workouts: 450 });
    expect(queueStrengthLogImport).toHaveBeenCalledExactlyOnceWith(TEST_API_USER.id, csv);

    const tooLong = await send('x'.repeat(MAX_STRENGTHLOG_CSV_LENGTH + 1));
    expect(tooLong.status).toBe(400);
    const tooLarge = await send('x'.repeat(6 * MAX_STRENGTHLOG_CSV_LENGTH + 2048));
    expect(tooLarge.status).toBe(413);
    expect(queueStrengthLogImport).toHaveBeenCalledTimes(1);
  });
});
