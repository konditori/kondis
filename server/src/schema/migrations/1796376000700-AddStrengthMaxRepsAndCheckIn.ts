import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE strength_set ADD COLUMN max_reps boolean NOT NULL DEFAULT false`.execute(db);
  await sql`
    ALTER TABLE strength_workout
      ADD COLUMN sleep smallint CHECK (sleep BETWEEN 1 AND 5),
      ADD COLUMN calories smallint CHECK (calories BETWEEN 1 AND 5),
      ADD COLUMN stress smallint CHECK (stress BETWEEN 1 AND 5)
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE strength_workout DROP COLUMN sleep, DROP COLUMN calories, DROP COLUMN stress`.execute(db);
  await sql`ALTER TABLE strength_set DROP COLUMN max_reps`.execute(db);
}
