import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMediumTestDatabase } from 'test/medium/test-db';

// pg_restore runs with an empty search_path. Creating activity inlines kondis_route_embedding into a generated column,
// so a function that only resolves its names through search_path makes every backup impossible to restore.
describe('route functions', () => {
  let db: ReturnType<typeof createMediumTestDatabase>;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it('resolve their names with an empty search_path, as pg_restore runs them', async () => {
    const { embedding, points } = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL search_path = ''`.execute(trx);
      const { rows } = await sql<{ embedding: string; points: number }>`
        SELECT
          public.kondis_route_embedding(route)::text AS embedding,
          public.ST_NPoints(public.kondis_normalize_route(route)) AS points
        FROM (SELECT public.ST_GeogFromText('LINESTRING(18.0 59.3, 18.1 59.35, 18.2 59.3)') AS route) AS input
      `.execute(trx);
      return rows[0];
    });

    expect(embedding.split(',')).toHaveLength(32);
    expect(points).toBe(65);
  });
});
