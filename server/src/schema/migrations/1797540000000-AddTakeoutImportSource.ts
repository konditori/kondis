import { Kysely, sql } from 'kysely';

// Strava exports and Kondis takeouts are sent to their own endpoints, and each import remembers which it is.
// Imports made before this were all treated as Strava exports.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE takeout_import
      ADD COLUMN source text NOT NULL DEFAULT 'strava' CHECK (source IN ('strava', 'kondis'))
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE takeout_import DROP COLUMN source`.execute(db);
}
