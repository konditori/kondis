import { type Kysely, sql } from 'kysely';

// StrengthLog calls it Squat. The key stays, so logged sets and imports keep their exercise.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`UPDATE exercise SET name = 'Squat' WHERE key = 'barbell_back_squat'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`UPDATE exercise SET name = 'Back squat' WHERE key = 'barbell_back_squat'`.execute(db);
}
