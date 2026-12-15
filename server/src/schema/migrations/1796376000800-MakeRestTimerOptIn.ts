import { type Kysely, sql } from 'kysely';

// The rest timer is opt in, as in StrengthLog: a switch that starts off, for everyone.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE strength_preference ADD COLUMN rest_timer boolean NOT NULL DEFAULT false`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE strength_preference DROP COLUMN rest_timer`.execute(db);
}
