import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { down, up } from 'src/schema/migrations/1797470000000-GranularApiScopes';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

class Rollback extends Error {}

describe('GranularApiScopes migration', () => {
  let db: ReturnType<typeof createMediumTestDatabase>;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  it('gives activity readers photos and records, adds an empty allowlist, and rolls back', async () => {
    const user = await createMediumFactory(db).newUser();
    const insert = (executor: Pick<typeof db, 'insertInto'>, name: string, scopes: string[]) =>
      executor
        .insertInto('mcp_credential')
        .values({
          user_id: user.id,
          name,
          kind: 'key',
          token_hash: name,
          refresh_hash: null,
          client_id: null,
          audience: null,
          scopes,
          expires_at: new Date(Date.now() + 86_400_000),
          refresh_expires_at: null,
          revoked_at: null,
          last_used_at: null,
        })
        .execute();

    await expect(
      db.transaction().execute(async (trx) => {
        const migrationDb = trx as unknown as Kysely<unknown>;
        await down(migrationDb);
        await insert(trx, 'reader', ['activities:read', 'location:read']);
        await insert(trx, 'importer', ['activities:import']);

        await up(migrationDb);
        const { rows } = await sql<{ name: string; scopes: string[]; allowed_ips: string[] }>`
          SELECT name, scopes, allowed_ips FROM mcp_credential WHERE user_id = ${user.id} ORDER BY name
        `.execute(trx);
        expect(rows).toEqual([
          { name: 'importer', scopes: ['activities:import'], allowed_ips: [] },
          {
            name: 'reader',
            scopes: ['activities:read', 'location:read', 'photos:read', 'records:read'],
            allowed_ips: [],
          },
        ]);

        await sql`
          UPDATE mcp_credential SET scopes = scopes || '{workouts:read}' WHERE user_id = ${user.id} AND name = 'reader'
        `.execute(trx);
        await down(migrationDb);
        const { rows: rolledBack } = await sql<{ scopes: string[] }>`
          SELECT scopes FROM mcp_credential WHERE user_id = ${user.id} AND name = 'reader'
        `.execute(trx);
        expect(rolledBack).toEqual([{ scopes: ['activities:read', 'location:read'] }]);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  });
});
