import { type Kysely, sql } from 'kysely';

// Gyms for the plate calculator, as StrengthLog's profiles: each with its unit, bars, plates and collar.
// Empty until the lifter saves one; until then the API derives them from bar_kg, collar_kg and plates.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE strength_preference ADD COLUMN gyms jsonb NOT NULL DEFAULT '[]'::jsonb`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE strength_preference DROP COLUMN gyms`.execute(db);
}
