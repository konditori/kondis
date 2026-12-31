import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseRepository } from 'src/repositories/database.repository';

import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

describe(DatabaseRepository.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  it('carries on after PostgreSQL closes its idle connections', async () => {
    const restarted = createMediumTestDatabase();
    try {
      const {
        rows: [{ pid }],
      } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(restarted);
      await sql`SELECT pg_terminate_backend(${pid}, 5000)`.execute(db);
      // The lost connection reaches the pool as an error event of its own.
      await new Promise((resolve) => setTimeout(resolve, 100));

      await expect(sql`SELECT 1`.execute(restarted)).resolves.toBeDefined();
    } finally {
      await restarted.destroy();
    }
  });
});
