import { type Kysely, sql } from 'kysely';

/**
The activity feed reads each strength workout's records.
*/
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE INDEX strength_record_workout_idx ON strength_record (workout_id)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX strength_record_workout_idx`.execute(db);
}
