import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type PromiseService } from 'src/effect';
import { ActivityType } from 'src/enum';
import { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { LiveService } from 'src/services/live-activity.service';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

describe(LiveService.name, () => {
  let db: KondisDatabase;
  let testApp: TestApp;
  let sut: PromiseService<LiveService>;
  let factory: ReturnType<typeof createMediumFactory>;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();
    sut = testApp.get(LiveService) as PromiseService<LiveService>;
    factory = createMediumFactory(db);
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    vi.restoreAllMocks();
    vi.spyOn(testApp.get(PostgresRealtimeRepository), 'emit').mockResolvedValue();
  });

  afterAll(async () => {
    await testApp?.destroy();
    await db?.destroy();
  });

  const start = (userId: string) =>
    sut.create(userId, { clientSessionId: randomUUID(), sport: ActivityType.Run, startedAt: new Date().toISOString() });

  it("drops a recording the server has not heard from in three hours from its owner's list", async () => {
    const runner = await factory.newUser();
    const current = await start(runner.id);
    const abandoned = await start(runner.id);
    await db
      .updateTable('live_activity')
      .set({ created_at: sql`now() - interval '1 day'`, last_received_at: sql`now() - interval '4 hours'` })
      .where('id', '=', abandoned.id)
      .execute();

    await expect(sut.list(runner.id)).resolves.toEqual([expect.objectContaining({ id: current.id })]);
    // Its page still opens, so the owner can discard it.
    await expect(sut.get(abandoned.id, runner.id)).resolves.toMatchObject({ id: abandoned.id });
  });

  it('takes a discarded recording off the list', async () => {
    const runner = await factory.newUser();
    const activity = await start(runner.id);

    await sut.discard(activity.id, runner.id);

    await expect(sut.list(runner.id)).resolves.toEqual([]);
    await expect(sut.get(activity.id, runner.id)).resolves.toMatchObject({ status: 'discarded' });
  });
});
