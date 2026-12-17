import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE strength_set ADD COLUMN target_rpe real CHECK (target_rpe BETWEEN 1 AND 10)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE strength_set DROP COLUMN target_rpe`.execute(db);
}
