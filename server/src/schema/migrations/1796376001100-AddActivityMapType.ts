import { type Kysely, sql } from 'kysely';

// How an activity's map is drawn: its route line or a heatmap. Null follows the sport's default.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE activity ADD COLUMN map_type text CHECK (map_type IN ('route', 'heatmap'))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE activity DROP COLUMN map_type`.execute(db);
}
