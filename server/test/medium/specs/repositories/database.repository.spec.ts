import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { UserRole } from 'src/enum';
import { DatabaseRepository } from 'src/repositories/database.repository';
import { UserRepository } from 'src/repositories/user.repository';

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

  const setup = () => ({ sut: new DatabaseRepository(db), users: new UserRepository(db) });

  it('commits work performed in a transaction', async () => {
    const { sut, users } = setup();

    await sut.withTransaction(async (trx) => {
      await trx
        .insertInto('user')
        .values({
          email: 'transaction@example.com',
          first_name: 'Transaction',
          last_name: 'User',
          password_hash: 'hash',
          role: UserRole.User,
        })
        .execute();
    });

    await expect(users.findByEmail('transaction@example.com')).resolves.toBeDefined();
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

  it('rolls back work when the transaction callback fails', async () => {
    const { sut, users } = setup();

    await expect(
      sut.withTransaction(async (trx) => {
        await trx
          .insertInto('user')
          .values({
            email: 'rollback@example.com',
            first_name: 'Rollback',
            last_name: 'User',
            password_hash: 'hash',
            role: UserRole.User,
          })
          .execute();
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    await expect(users.findByEmail('rollback@example.com')).resolves.toBeUndefined();
  });
});
