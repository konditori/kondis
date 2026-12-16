import { type Kysely, sql } from 'kysely';

// What recorded an activity, such as "Zwift" or "Garmin Edge 540", read from the activity file.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE activity ADD COLUMN recording_device text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE activity DROP COLUMN recording_device`.execute(db);
}
