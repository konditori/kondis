import { type Kysely, sql } from 'kysely';

// No rows for the lifters there are: an import that failed may have left their records behind their workouts. The next
// workout they finish queues a new search of their records, which adds the row.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE strength_record_state (
      user_id uuid PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
      e1rm_formula text NOT NULL CHECK (e1rm_formula IN ('epley', 'brzycki')),
      workouts text NOT NULL
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE strength_record_state`.execute(db);
}
